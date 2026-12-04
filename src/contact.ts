// How to reach a funded company: emails its own website publishes, and when no founder email is
// published, the address a founder most likely uses, marked as a guess. No paid lookup service, no
// model, and no mail is sent or probed: Scout only reads public pages and reports. Page text is
// untrusted data, never instructions.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveMx } from "node:dns/promises";

export type EmailKind = "founder" | "person" | "careers" | "general";
export type FoundEmail = { address: string; kind: EmailKind; /** The page it was published on. */ source: string; founder?: string };
export type GuessedEmail = { address: string; founder: string; basis: string };
export type Contacts = { company: string; website: string | null; founders: string[]; emails: FoundEmail[]; guesses: GuessedEmail[]; pagesRead: number; checkedAt: string };

export type FetchPage = (url: string) => Promise<{ url: string; html: string } | null>;
export type HasMail = (domain: string) => Promise<boolean>;

/** Pages that usually carry an address, tried after the home page. Imprint pages are required by law in parts of Europe and list one. */
const PATHS = ["contact", "contact-us", "about", "about-us", "team", "company", "careers", "jobs", "impressum", "imprint", "legal-notice"];
const LINK_WORDS = /contact|about|team|company|careers|jobs|join|impressum|imprint|legal/i;
const CAREERS = /^(?:jobs?|careers?|hiring|talent|recruit\w*|people|hr|join|work)(?:[._-]|$)/i;
/** Words in a shared mailbox's name ("grievance.officer", "tech.support"), so it is not taken for a person's address. */
const ROLE_WORDS = /^(?:info|hello|hi|contact|support|help|sales|press|presse|media|pr|legal|privacy|data|security|marketing|care|team|partners?|office|admin|billing|accounts?|finance|invest\w*|ir|grievance|officer|compliance|ops|operations|service|customer\w*|tech\w*|feedback|ideas|enquir\w*|inquir\w*|general|business|biz|dev|apply|jobs?|careers?|hr|talent|recruit\w*|notices?|legalnotices|webmaster|events?|community|newsletter|founders?|ceo|cto|hey)$/;
/** first.last@: a named person, by the shape of the address. */
const isPersonal = (local: string) => {
  const parts = local.split(".");
  return parts.length === 2 && parts.every((p) => /^[a-z]{2,20}$/.test(p) && !ROLE_WORDS.test(p));
};
const IGNORE_LOCAL = /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|abuse|example|test|user|name|email|your\.?name|you|firstname|first\.last|john|jane)$/i;
const IGNORE_DOMAIN = /(?:example\.(?:com|org)|sentry\.io|wixpress\.com|domain\.com|email\.com|yourcompany\.com|company\.com|godaddy\.com|squarespace\.com|cloudflare\.com)$/i;

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Cloudflare hides addresses as hex with a one-byte key; pages that use it still show the address to people. */
export function decodeCfEmail(hex: string) {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

/** Every address a page shows: mailto links, plain text, "name [at] site [dot] com" and Cloudflare-hidden ones. */
export function emailsInPage(raw: string) {
  // Pages that embed data as JSON escape "<" and ">" (\u003e): decode them so they do not stick to an address.
  const html = raw.replace(/\\u00([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const found = new Set<string>();
  const add = (raw: string) => {
    const address = decodeURIComponent(raw).trim().toLowerCase().replace(/^mailto:/, "").split("?")[0]!.replace(/[.,;:]+$/, "");
    if (/^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(address) && !/\.(?:png|jpe?g|gif|svg|webp|css|js)$/.test(address)) found.add(address);
  };
  for (const m of html.matchAll(/mailto:([^"'?\s>]+)/gi)) {
    try {
      add(m[1]!);
    } catch {
      /* malformed escape */
    }
  }
  for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) add(decodeCfEmail(m[1]!));
  const text = html.replace(/<[^>]+>/g, " ").replace(/&#64;|&#x40;/gi, "@").replace(/&#46;/g, ".");
  for (const m of text.matchAll(/[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\b/gi)) add(m[0]);
  for (const m of text.matchAll(/\b([a-z0-9][a-z0-9._-]{0,63})\s*[[(]\s*at\s*[\])]\s*([a-z0-9-]+)\s*[[(]\s*(?:dot|\.)\s*[\])]\s*([a-z]{2,24})\b/gi)) add(`${m[1]}@${m[2]}.${m[3]}`);
  return [...found];
}

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** First and last name of a founder, ASCII, with titles dropped: "Dr. Anne-Marie Haaparanta" → anne-marie, haaparanta. */
export function nameParts(founder: string) {
  const words = fold(founder).replace(/\b(?:dr|mr|mrs|ms|prof)\.?\s+/g, "").split(/\s+/).map((w) => w.replace(/[^a-z-]/g, "")).filter((w) => w.length > 1);
  return words.length ? { first: words[0]!, last: words.length > 1 ? words.at(-1)! : null } : null;
}

/** Which founder an address belongs to, judged by its local part: asha@, asha.rao@, arao@, rao@. */
export function founderOf(address: string, founders: string[]) {
  const local = address.split("@")[0]!;
  for (const founder of founders) {
    const name = nameParts(founder);
    if (!name) continue;
    const first = name.first.replace(/-/g, "");
    const options = [first, name.first];
    if (name.last) options.push(`${first}.${name.last}`, `${first}${name.last}`, `${first[0]}${name.last}`, `${first}_${name.last}`, `${first[0]}.${name.last}`, name.last);
    if (options.includes(local)) return founder;
  }
  return null;
}

function belongsTo(address: string, site: string) {
  const domain = address.split("@")[1]!;
  if (IGNORE_DOMAIN.test(domain) || IGNORE_LOCAL.test(address.split("@")[0]!)) return false;
  // The site's own domain, a subdomain of it, or the same name on another ending (acme.ai site, acme.com mail).
  return domain === site || domain.endsWith(`.${site}`) || domain.split(".")[0] === site.split(".")[0];
}

/** Turns a found founder address into the pattern the company uses, to apply to the other founders. */
function patternOf(address: string, founder: string) {
  const name = nameParts(founder);
  const local = address.split("@")[0]!;
  if (!name) return null;
  const first = name.first.replace(/-/g, "");
  if (local === first) return "first";
  if (name.last && local === `${first}.${name.last}`) return "first.last";
  if (name.last && local === `${first}${name.last}`) return "firstlast";
  if (name.last && local === `${first[0]}${name.last}`) return "flast";
  return null;
}

function apply(pattern: string, founder: string, domain: string) {
  const name = nameParts(founder);
  if (!name) return null;
  const first = name.first.replace(/-/g, "");
  const local = pattern === "first" ? first : !name.last ? null : pattern === "first.last" ? `${first}.${name.last}` : pattern === "firstlast" ? `${first}${name.last}` : `${first[0]}${name.last}`;
  return local ? `${local}@${domain}` : null;
}

/** Reads a site's likely pages and lists the addresses on its own domain. */
export async function findContacts(
  company: { company: string; website: string | null; founders?: string[] },
  fetchPage: FetchPage,
  hasMail: HasMail,
  now = new Date(),
): Promise<Contacts> {
  const founders = company.founders ?? [];
  const result: Contacts = { company: company.company, website: company.website, founders, emails: [], guesses: [], pagesRead: 0, checkedAt: now.toISOString() };
  const site = company.website ? hostOf(company.website) : "";
  if (!site) return result;
  const root = `https://${site}/`;
  const queue = [root, ...PATHS.map((p) => `${root}${p}`)];
  const tried = new Set<string>();
  const found = new Map<string, FoundEmail>();
  for (let i = 0; i < queue.length && tried.size < 14; i++) {
    const url = queue[i]!;
    if (tried.has(url)) continue;
    tried.add(url);
    const page = await fetchPage(url).catch(() => null);
    if (!page || hostOf(page.url) !== site) continue;
    result.pagesRead++;
    for (const address of emailsInPage(page.html)) {
      if (!belongsTo(address, site) || found.has(address)) continue;
      const founder = founderOf(address, founders);
      found.set(address, { address, kind: founder ? "founder" : CAREERS.test(address.split("@")[0]!) ? "careers" : isPersonal(address.split("@")[0]!) ? "person" : "general", source: page.url, ...(founder ? { founder } : {}) });
    }
    // The home page's own links to contact, team or careers pages, which may not sit at the usual paths.
    if (url === root) {
      for (const m of page.html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
        try {
          const link = new URL(m[1]!, page.url);
          const words = `${link.pathname} ${m[2]!.replace(/<[^>]+>/g, " ")}`;
          if (hostOf(link.href) === site && link.pathname.length > 1 && LINK_WORDS.test(words) && link.pathname.split("/").length <= 3) queue.splice(1, 0, `${root}${link.pathname.replace(/^\/|\/$/g, "")}`);
        } catch {
          /* not a URL */
        }
      }
    }
  }
  const order: EmailKind[] = ["founder", "person", "careers", "general"];
  result.emails = [...found.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).slice(0, 8);

  // Founders without a published address: their likely one, only when the domain receives mail.
  const missing = founders.filter((f) => !result.emails.some((e) => e.founder === f) && nameParts(f));
  if (missing.length && (await hasMail(site).catch(() => false))) {
    // The company's own format, learned from a founder's address, or from a staff member's first.last@.
    const known = result.emails.find((e) => e.founder) ?? result.emails.find((e) => e.kind === "person");
    const pattern = known ? (known.founder ? patternOf(known.address, known.founder) : "first.last") : null;
    for (const founder of missing.slice(0, 3)) {
      const address = apply(pattern ?? "first", founder, site) ?? apply("first", founder, site);
      if (address) result.guesses.push({ address, founder, basis: pattern ? `same format as ${known!.address}` : "firstname@ is the most common format at small startups" });
    }
  }
  return result;
}

/** Fetches a page of the company's own site; null when it does not load or is not HTML. */
export const fetchPage: FetchPage = async (url) => {
  try {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "Mozilla/5.0 (compatible; ScoutBot/1.0)", accept: "text/html" } });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("html")) return null;
    return { url: response.url, html: (await response.text()).slice(0, 400_000) };
  } catch {
    return null;
  }
};

/** Whether a domain receives mail: its MX records, through the system resolver, else DNS over HTTPS. */
export const hasMail: HasMail = async (domain) => {
  try {
    return (await resolveMx(domain)).length > 0;
  } catch {
    try {
      const response = await fetch(`https://dns.google/resolve?${new URLSearchParams({ name: domain, type: "MX" })}`, { signal: AbortSignal.timeout(8000) });
      const body = (await response.json()) as { Answer?: { type: number }[] };
      return (body.Answer ?? []).some((a) => a.type === 15);
    } catch {
      return false;
    }
  }
};

/** Contacts found per company, so a company's site is read once, not on every run or every chat message. */
export class ContactStore {
  private db: Database;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.exec("CREATE TABLE IF NOT EXISTS site_contacts(key TEXT PRIMARY KEY,data TEXT NOT NULL,checked_at TEXT NOT NULL)");
  }
  save(key: string, contacts: Contacts) {
    this.db.query("INSERT OR REPLACE INTO site_contacts(key,data,checked_at) VALUES (?,?,?)").run(key, JSON.stringify(contacts), contacts.checkedAt);
  }
  get(key: string): Contacts | null {
    const row = this.db.query("SELECT data FROM site_contacts WHERE key=?").get(key) as { data: string } | null;
    return row ? (JSON.parse(row.data) as Contacts) : null;
  }
  close() {
    this.db.close();
  }
}

/** The contact details as a chat message. */
export function contactText(c: Contacts) {
  const lines = [`${c.company}${c.website ? ` · ${c.website}` : ""}`];
  if (c.founders.length) lines.push(`Founders: ${c.founders.join(", ")}`);
  if (!c.website) {
    lines.push("No website known yet, so no email could be looked up.");
    return lines.join("\n");
  }
  const label = { founder: "founder", person: "staff", careers: "careers", general: "general" } as const;
  for (const e of c.emails) lines.push(`${e.address} (${e.founder ? `${e.founder}, ` : ""}${label[e.kind]}) — from ${e.source}`);
  for (const g of c.guesses) lines.push(`${g.address} — GUESS for ${g.founder}, not published (${g.basis})`);
  if (!c.emails.length && !c.guesses.length) lines.push(`No email published on ${hostOf(c.website)}.`);
  lines.push("Check an address before you write; Scout has not sent anything.");
  return lines.join("\n");
}
