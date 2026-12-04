// Finds a company's website without a search service: try the domains a company of that name
// would use, and accept one only when the page itself carries the company's name.
import { coreKey, isAmbiguousName, nameRegex } from "./names.ts";

/** Reads a page's title (and site name). Resolves null when the page does not load. */
export type ReadTitle = (url: string) => Promise<string | null>;

const ENDINGS = ["com", "ai", "io", "co", "in", "app", "dev", "so", "xyz", "tech"];
/** A company's own country domain is often its main site in Europe and elsewhere. */
const COUNTRY_ENDINGS: Record<string, string[]> = {
  finland: ["fi"], germany: ["de"], france: ["fr"], "united kingdom": ["co.uk", "uk"], uk: ["co.uk", "uk"], sweden: ["se"], norway: ["no"], denmark: ["dk"],
  netherlands: ["nl"], spain: ["es"], italy: ["it"], switzerland: ["ch"], austria: ["at"], belgium: ["be"], poland: ["pl"], portugal: ["pt"], ireland: ["ie"],
  estonia: ["ee"], india: ["in", "co.in"], australia: ["com.au"], canada: ["ca"], israel: ["co.il"], japan: ["jp"], singapore: ["sg"], brazil: ["com.br"],
};
/** A country domain (.in, .de, .co.uk) of a country other than the company's: a namesake abroad, not its site. */
export function foreignDomain(url: string, country?: string | null) {
  const own = COUNTRY_ENDINGS[(country ?? "").trim().toLowerCase()];
  if (!country || (!own && !/united states|usa|^us$/i.test(country))) return false;
  const host = url.replace(/^https?:\/\//, "").split("/")[0]!;
  const ending = Object.values(COUNTRY_ENDINGS).flat().filter((e) => host.endsWith(`.${e}`)).sort((a, b) => b.length - a.length)[0];
  return !!ending && !(own ?? []).includes(ending);
}

/** Words that describe the trade rather than name the company: "Askel Healthcare" is askel. */
const TRADE_WORDS = /^(?:health|healthcare|therapeutics|bio|biotech|robotics|energy|wealth|ai|labs?|technologies|tech|systems|industries|fusion|capital|finance|analytics|software|security|materials|medical|motors|space|foods?|health|networks?|data|cloud|studios?|ventures|group|global|hq)$/i;

/** The name without trade words, when that leaves a distinctive word: "Askel Healthcare" → askel. */
export function shortCore(company: string) {
  const words = company.trim().toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  if (words.length < 2 || !words.slice(1).every((w) => TRADE_WORDS.test(w)) || words[0]!.length < 4) return null;
  return words[0]!;
}

/** Likely home pages for a company name, most likely first. "Karta AI" → karta.ai, karta.com, getkarta.com, ... */
export function candidateSites(company: string, country?: string | null) {
  const core = coreKey(company);
  if (core.length < 3) return [];
  const stated = /\.([a-z]{2,5})$/i.exec(company.trim())?.[1]?.toLowerCase();
  const suffix = /\bai$/i.test(company.trim()) ? "ai" : null;
  const endings = [...new Set([stated, suffix, ...ENDINGS].filter((e): e is string => !!e))];
  // "PowerUp Money" → powerup.money: some names are the domain, with the last word as its ending.
  const words = company.trim().toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  const spelled = words.length >= 2 && /^[a-z]{2,10}$/.test(words.at(-1)!) ? [`${words.slice(0, -1).join("")}.${words.at(-1)}`] : [];
  const local = COUNTRY_ENDINGS[(country ?? "").trim().toLowerCase()] ?? [];
  const short = shortCore(company);
  const hosts = [...spelled, ...endings.map((e) => `${core}.${e}`), ...local.map((e) => `${core}.${e}`), `get${core}.com`, `try${core}.com`, `${core}hq.com`, `use${core}.com`, `${core}app.com`,
    ...(short ? [`${short}.com`, ...local.map((e) => `${short}.${e}`), `${short}.ai`, `${short}.io`] : [])];
  return [...new Set(hosts)].map((host) => `https://${host}/`);
}

const GENERIC_WORDS = new Set(["platform", "company", "startup", "solutions", "services", "building", "provides", "offers", "based", "business", "businesses", "technology", "powered", "india", "indian", "global"]);
const stem = (word: string) => word.replace(/(?:ing|ers?|ies|es|s)$/, "");

/**
 * The first candidate whose page names the company and describes the same kind of business.
 * Another company can share the name ("BioStack"), so the page must also share a distinctive word
 * with what this company does. When nothing is known about the company, only an unusual name is trusted.
 */
export async function findWebsite(target: { company: string; whatItDoes?: string | null; country?: string | null }, read: ReadTitle, limit = 16) {
  const named = nameRegex(target.company);
  const hints = [...new Set((target.whatItDoes ?? "").toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 5 && !GENERIC_WORDS.has(word)).map(stem))];
  for (const url of candidateSites(target.company, target.country).slice(0, limit)) {
    if (foreignDomain(url, target.country)) continue;
    const page = (await read(url).catch(() => null))?.toLowerCase();
    if (!page || !named.test(page)) continue;
    // The company's own name must not count as a description word ("Glazeworks" is not proof of glazes).
    const rest = page.replace(new RegExp(named.source, "gi"), " ").replace(new RegExp(coreKey(target.company), "g"), " ");
    if (hints.length ? !hints.some((word) => rest.includes(word)) : isAmbiguousName(target.company)) continue;
    return url;
  }
  return null;
}

/** Fetches a page and returns its title, site name and description as one line of text. */
export const readTitle: ReadTitle = async (url) => {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 (compatible; ScoutBot/1.0)", accept: "text/html" } });
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes("html")) return null;
  // The page must still be the candidate's own site, not a parked-domain or marketplace redirect.
  if (new URL(response.url).hostname.replace(/^www\./, "") !== new URL(url).hostname) return null;
  const html = (await response.text()).slice(0, 60_000);
  const pick = (pattern: RegExp) => pattern.exec(html)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  const text = [
    pick(/<title[^>]*>([^<]{1,200})<\/title>/i),
    pick(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{1,120})["']/i),
    pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i),
  ].filter(Boolean).join(" | ");
  return text || null;
};

/** A page's address after redirects and its HTML; null when it does not load. */
export type FetchHtml = (url: string) => Promise<{ url: string; html: string } | null>;

const NOT_A_COMPANY_SITE = /(?:^|\.)(?:linkedin|twitter|x|facebook|instagram|youtube|medium|crunchbase|github|google|apple|wikipedia|tiktok|t|bit|lnkd|substack|techcrunch|forbes|bloomberg|reuters|prnewswire|businesswire|globenewswire|sec|pitchbook|tracxn|angel|wellfound|ycombinator|producthunt)\.[a-z.]+$/;

/**
 * The company's site among the links of an article about it: a link whose domain is the company's
 * name ("Pangram" → pangram.com, getpangram.ai). Outlets link the company they write about, and
 * roundups link every company they list, so the name decides which link is whose.
 */
export function websiteFromArticle(company: string, html: string, articleUrl: string) {
  const core = coreKey(company);
  if (core.length < 3) return null;
  const own = (() => {
    try {
      return new URL(articleUrl).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  for (const m of html.matchAll(/href=["'](https?:\/\/[^"'#?\s]+)/gi)) {
    let host: string;
    try {
      host = new URL(m[1]!).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }
    if (!host || host === own || host.endsWith(`.${own}`) || NOT_A_COMPANY_SITE.test(host)) continue;
    const label = host.split(".").slice(0, -1).join("").replace(/-/g, "");
    const bare = label.replace(/^(?:get|try|use|join|go|hey)/, "").replace(/(?:hq|app|ai|labs|inc|io)$/, "");
    const short = shortCore(company);
    if (label === core || bare === core || (short && (label === short || bare === short)) || (core.length >= 5 && label.startsWith(core) && label.length <= core.length + 4)) return `https://${host}/`;
  }
  return null;
}

export const fetchHtml: FetchHtml = async (url) => {
  try {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(12_000), headers: { "user-agent": "Mozilla/5.0 (compatible; ScoutBot/1.0)", accept: "text/html" } });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("html")) return null;
    return { url: response.url, html: (await response.text()).slice(0, 1_500_000) };
  } catch {
    return null;
  }
};

/** The company's website: first from the articles that reported its round, then by trying likely domains. */
export async function findCompanyWebsite(
  target: { company: string; whatItDoes?: string | null; country?: string | null; sources?: { kind: string; url: string }[]; sourceUrl?: string },
  read: ReadTitle,
  fetch: FetchHtml = fetchHtml,
) {
  const articles = [...new Set([...(target.sources ?? []).filter((s) => s.kind === "news").map((s) => s.url), ...(target.sourceUrl && !/sec\.gov|x\.com/.test(target.sourceUrl) ? [target.sourceUrl] : [])])];
  for (const url of articles.slice(0, 3)) {
    const page = await fetch(url).catch(() => null);
    const site = page && websiteFromArticle(target.company, page.html, page.url);
    if (site) return site;
  }
  return findWebsite(target, read);
}
