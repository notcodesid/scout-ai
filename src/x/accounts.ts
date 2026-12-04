// Ties X accounts to companies on the funding radar, then reads those accounts' own posts.
// An account is accepted only when its profile or a post proves the link; names alone are not enough.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isAmbiguousName, isFounder, nameRegex } from "../names.ts";
import type { RadarStore } from "../radar/radar.ts";
import { companyKey, sameCompany } from "../radar/contracts.ts";
import { FOUNDER_BIO, JOB_ACCOUNT, classifyKnown, type Lead, type Tweet } from "./contracts.ts";
import type { XProviders } from "./leads.ts";

export type FundedTarget = {
  key: string;
  company: string;
  founders: string[];
  website: string | null;
  stage: string;
  amount: string | null;
  sourceUrl: string;
};

/** The funded companies as the X agent needs them. */
export function fundedTargets(radar: RadarStore): FundedTarget[] {
  return radar.all().map((c) => ({
    key: c.key, company: c.company, founders: c.founders ?? [], website: c.website ?? null, stage: c.stage, amount: c.amount, sourceUrl: c.sourceUrl,
  }));
}

export type XAccount = { handle: string; name: string; kind: "company" | "founder" | "team"; followers: number; evidence: string };
export type CompanyAccounts = { key: string; company: string; accounts: XAccount[]; checkedAt: string };

const host = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch {
    return "";
  }
};
const WORKS_THERE = /\b(?:co-?founder|founder|founding|ceo|cto|coo|cpo|building|head|lead|engineer|designer|product|growth|marketing|sales|ops|team|working|at)\b|@/i;
const squash = (value: string) => value.replace(/\s+/g, " ").trim();

const INDIA_HINT = /\b(?:india|bharat|bangalore|bengaluru|blr|mumbai|delhi|ncr|gurgaon|gurugram|noida|hyderabad|pune|chennai|kolkata|ahmedabad|jaipur|kochi|iit\w*|iim\w*|bits|nit\w*)\b|🇮🇳/i;

/**
 * Decides whether a post's author belongs to the company, and in what role.
 * `companyHandles` are the company's own accounts already proven by their website link.
 */
export function judgeAccount(target: FundedTarget, tweet: Tweet, companyHandles: string[] = []): XAccount | null {
  const author = tweet.author ?? {};
  const handle = author.userName ?? "";
  const name = squash(author.name ?? "");
  if (!handle || !name) return null;
  const bio = squash(author.profile_bio?.description ?? author.description ?? "");
  // Profile links arrive shortened in the bio; the expanded forms sit in the entities.
  const profile = `${bio} ${JSON.stringify(author.profile_bio?.entities ?? "")} ${JSON.stringify(author.entities ?? "")}`.toLowerCase();
  if (author.isAutomated || JOB_ACCOUNT.test(`${handle} ${name}`)) return null;
  const site = host(target.website);
  const named = nameRegex(target.company);
  const ambiguous = isAmbiguousName(target.company);
  const linksSite = !!site && profile.includes(site);
  const bioNames = named.test(bio);
  const account = (kind: XAccount["kind"], evidence: string): XAccount => ({ handle, name, kind, followers: author.followers ?? 0, evidence });

  // The company's own page: it carries the company's name and its profile links the company's website.
  // The name alone is not enough: several unrelated accounts usually share it.
  const core = companyKey(target.company).replace(/(ai|com)$/, "");
  const nameIsCompany = sameCompany(name, target.company) || (core.length >= 5 && companyKey(handle).startsWith(core));
  if (nameIsCompany && linksSite && !isFounder(name, target.founders)) return account("company", `profile links ${site}`);
  // A founder the funding article named: the profile, or failing that the post, must tie them to the company.
  if (isFounder(name, target.founders)) {
    if (linksSite || bioNames) return account("founder", `named founder; bio: ${bio.slice(0, 100)}`);
    if (!ambiguous && named.test(tweet.text ?? "")) return account("founder", `named founder; posted about ${target.company}`);
    return null;
  }
  // Someone whose bio says they work there now. The bio must point at the proven company account or website,
  // or at least place them in India; a short or common company name always needs the website.
  const tagsCompany = companyHandles.some((h) => new RegExp(`@${h}\\b`, "i").test(bio));
  const past = new RegExp(`(?:used to|formerly|previously|\\bex[- ]|\\bprev\\b\\.?|alum|was at)[^|•·,.;]{0,40}(?:${named.source}|@${companyHandles.join("|@") || "\\0"})`, "i").test(bio);
  if ((bioNames || tagsCompany) && WORKS_THERE.test(bio) && !past && (!ambiguous || linksSite || tagsCompany) && (linksSite || tagsCompany || INDIA_HINT.test(`${bio} ${author.location ?? ""}`))) {
    return account(/\b(?:co-?founder|founder|ceo|cto|coo|cpo)\b/i.test(bio) ? "founder" : "team", `bio: ${bio.slice(0, 100)}`);
  }
  return null;
}

/** Remembers which accounts belong to which funded company, so they are looked up once. */
export class XAccountStore {
  private db: Database;

  constructor(path = ".data/radar.db") {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS xaccounts(key TEXT PRIMARY KEY,data TEXT NOT NULL,checked TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS xwatch(handle TEXT PRIMARY KEY,name TEXT NOT NULL,company TEXT,added TEXT NOT NULL)`);
  }

  /** Founders seen hiring once are watched from then on, whatever words their next post uses. */
  watch(lead: Lead, now = new Date()) {
    this.db.prepare("INSERT OR IGNORE INTO xwatch VALUES(?,?,?,?)").run(lead.handle.toLowerCase(), lead.name, lead.company, now.toISOString());
  }

  watched() {
    return this.db.prepare("SELECT handle,name,company FROM xwatch ORDER BY added").all() as { handle: string; name: string; company: string | null }[];
  }

  get(key: string) {
    const row = this.db.prepare("SELECT data FROM xaccounts WHERE key=?").get(key) as { data: string } | null;
    return row ? (JSON.parse(row.data) as CompanyAccounts) : null;
  }

  save(found: CompanyAccounts) {
    this.db.prepare("INSERT INTO xaccounts VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,checked=excluded.checked")
      .run(found.key, JSON.stringify(found), found.checkedAt);
  }

  all() {
    return (this.db.prepare("SELECT data FROM xaccounts").all() as { data: string }[]).map((row) => JSON.parse(row.data) as CompanyAccounts);
  }

  close() {
    this.db.close();
  }
}

export const ACCOUNT_LIMITS = { resolvePages: 2, postPages: 2, accountsPerCompany: 6, accountsPerSearch: 10, recheckDays: 14 };

/** Finds the company's accounts among the authors of recent posts that mention it. */
export async function resolveAccounts(target: FundedTarget, providers: XProviders, now = new Date()) {
  const found = new Map<string, XAccount>();
  const seen: Tweet[] = [];
  const failures: string[] = [];
  let requests = 0;
  const core = target.company.replace(/\s+(?:AI|Labs?|Technologies)$/i, "").trim();
  const site = host(target.website);
  const queries = [`"${core}" -filter:retweets`, ...(site ? [`"${site}" -filter:retweets`] : [])];
  for (const query of queries) {
    let cursor = "";
    for (let page = 0; page < ACCOUNT_LIMITS.resolvePages; page++) {
      try {
        requests++;
        const result = await providers.search(query, cursor);
        seen.push(...result.tweets);
        if (!result.nextCursor || !result.tweets.length) break;
        cursor = result.nextCursor;
      } catch (error) {
        failures.push(`accounts ${target.company}: ${(error as Error).message.slice(0, 100)}`);
        break;
      }
    }
  }
  // Company pages first: a bio that tags a proven company account is the best evidence for a person.
  const add = (account: XAccount | null) => {
    if (account && !found.has(account.handle.toLowerCase())) found.set(account.handle.toLowerCase(), account);
  };
  for (const tweet of seen) {
    const account = judgeAccount(target, tweet);
    if (account?.kind === "company") add(account);
  }
  const companyHandles = [...found.values()].map((a) => a.handle);
  for (const tweet of seen) add(judgeAccount(target, tweet, companyHandles));
  const order = { founder: 0, company: 1, team: 2 } as const;
  const accounts = [...found.values()].sort((a, b) => order[a.kind] - order[b.kind] || b.followers - a.followers).slice(0, ACCOUNT_LIMITS.accountsPerCompany);
  return { accounts: { key: target.key, company: target.company, accounts, checkedAt: now.toISOString() } satisfies CompanyAccounts, requests, failures };
}

export type AccountRun = { /** Every post read from known accounts, kept for auditing the filter. */ raw: Tweet[]; leads: Lead[]; requests: number; resolved: number; companiesWithAccounts: number; accounts: number; dropped: Record<string, number>; failures: string[] };

/** For each funded company: look up its accounts if not known, then read their recent posts for openings. */
export async function runAccountLeads(
  targets: FundedTarget[], providers: XProviders, store: XAccountStore,
  options: { hours?: number; now?: Date; resolveLimit?: number } = {},
): Promise<AccountRun> {
  const now = options.now ?? new Date();
  const hours = options.hours ?? 72;
  const run: AccountRun = { raw: [], leads: [], requests: 0, resolved: 0, companiesWithAccounts: 0, accounts: 0, dropped: {}, failures: [] };
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString().slice(0, 10);
  const watched = new Map<string, { account: XAccount; target: FundedTarget }>();
  for (const target of targets) {
    let known = store.get(target.key);
    const stale = !known || now.getTime() - Date.parse(known.checkedAt) > ACCOUNT_LIMITS.recheckDays * 86_400_000;
    if (stale && run.resolved < (options.resolveLimit ?? Infinity)) {
      const result = await resolveAccounts(target, providers, now);
      run.requests += result.requests;
      run.failures.push(...result.failures);
      run.resolved++;
      // A failed lookup that found nothing is not recorded, so it is retried next run.
      if (result.accounts.accounts.length || !result.failures.length) store.save((known = result.accounts));
    }
    if (!known?.accounts.length) continue;
    run.companiesWithAccounts++;
    run.accounts += known.accounts.length;
    for (const account of known.accounts) watched.set(account.handle.toLowerCase(), { account, target });
  }
  // Read every known account's recent posts, several accounts per search, so the cost grows with the
  // number of accounts divided by the batch size, not with the number of companies.
  const handles = [...watched.keys()];
  for (let i = 0; i < handles.length; i += ACCOUNT_LIMITS.accountsPerSearch) {
    const batch = handles.slice(i, i + ACCOUNT_LIMITS.accountsPerSearch);
    const query = `(${batch.map((handle) => `from:${watched.get(handle)!.account.handle}`).join(" OR ")}) -filter:retweets -filter:replies since:${since}`;
    let cursor = "";
    for (let page = 0; page < ACCOUNT_LIMITS.postPages; page++) {
      try {
        run.requests++;
        const result = await providers.search(query, cursor);
        for (const tweet of result.tweets) {
          const who = watched.get((tweet.author?.userName ?? "").toLowerCase());
          if (!who) continue;
          run.raw.push(tweet);
          const verdict = classifyKnown(tweet, now, who.account.kind === "team" ? "team" : "founder", who.target.company, hours);
          if ("dropped" in verdict) run.dropped[verdict.dropped] = (run.dropped[verdict.dropped] ?? 0) + 1;
          else run.leads.push({ ...verdict.lead, poster: who.account.kind === "founder" ? "founder" : "team", funded: { company: who.target.company, stage: who.target.stage, amount: who.target.amount, sourceUrl: who.target.sourceUrl } });
        }
        if (!result.nextCursor || !result.tweets.length) break;
        cursor = result.nextCursor;
      } catch (error) {
        run.failures.push(`posts of ${batch.length} accounts: ${(error as Error).message.slice(0, 100)}`);
        break;
      }
    }
  }
  return run;
}

/** Marks a keyword lead as funded when its poster or its company is on the radar. */
export function tagFunded(lead: Lead, targets: FundedTarget[], accounts: CompanyAccounts[]): Lead {
  const byHandle = accounts.find((c) => c.accounts.some((a) => a.handle.toLowerCase() === lead.handle.toLowerCase()));
  const target = targets.find((t) => t.key === byHandle?.key) ?? (lead.company ? targets.find((t) => sameCompany(t.company, lead.company!.replace(/^@/, ""))) : undefined);
  return target ? { ...lead, funded: { company: target.company, stage: target.stage, amount: target.amount, sourceUrl: target.sourceUrl } } : lead;
}

/** Reads the recent posts of founders on the watch list, a few accounts per search. */
export async function runWatchLeads(providers: XProviders, store: XAccountStore, options: { hours?: number; now?: Date; skip?: Set<string> } = {}) {
  const now = options.now ?? new Date();
  const hours = options.hours ?? 72;
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString().slice(0, 10);
  const watched = store.watched().filter((w) => !options.skip?.has(w.handle));
  const run = { leads: [] as Lead[], requests: 0, watched: watched.length, failures: [] as string[] };
  for (let i = 0; i < watched.length; i += 8) {
    const batch = watched.slice(i, i + 8);
    const byHandle = new Map(batch.map((w) => [w.handle, w]));
    try {
      run.requests++;
      const result = await providers.search(`(${batch.map((w) => `from:${w.handle}`).join(" OR ")}) -filter:retweets -filter:replies since:${since}`, "");
      for (const tweet of result.tweets) {
        const who = byHandle.get((tweet.author?.userName ?? "").toLowerCase());
        if (!who) continue;
        const verdict = classifyKnown(tweet, now, "founder", who.company ?? `@${who.handle}`, hours);
        if ("lead" in verdict) run.leads.push({ ...verdict.lead, company: who.company });
      }
    } catch (error) {
      run.failures.push(`watch list: ${(error as Error).message.slice(0, 100)}`);
    }
  }
  return run;
}
