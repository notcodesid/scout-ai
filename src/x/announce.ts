// Funding rounds from the people who raised them: founders and companies announcing on X.
// This is often the first public sign of a round, and it gives the founder's X account directly.
// No model reads the posts: a post is kept only when the poster is clearly a founder or the company
// itself, opens by stating its own round, and names a stage or a sum.
import { EARLY_ROUND_MAX_USD_MN, EARLY_STAGES, amountUsdMn, companyKey, findAmounts, regionOf, stageFromText, type FundedCompany, type Stage } from "../radar/contracts.ts";
import type { RadarStore } from "../radar/radar.ts";
import type { XAccountStore } from "./accounts.ts";
import { FOUNDER_BIO, JOB_ACCOUNT, type Tweet } from "./contracts.ts";
import type { XProviders } from "./leads.ts";

export function announcementQueries(since: Date) {
  const tail = `-filter:replies -filter:retweets lang:en since:${since.toISOString().slice(0, 10)}`;
  return [
    `("we raised" OR "we've raised" OR "we just raised" OR "we have raised" OR "we closed" OR "we've closed") (seed OR "pre-seed" OR "Series A" OR round)`,
    `("announcing our" OR "excited to announce" OR "thrilled to announce" OR "proud to announce" OR "today we're announcing") (seed OR "pre-seed" OR "Series A") (raised OR round OR funding)`,
    `("has raised" OR "I raised" OR "our seed round" OR "our pre-seed" OR "our Series A") (seed OR "pre-seed" OR "Series A") (led OR backed OR investors)`,
  ].map((query) => `${query} ${tail}`);
}

const SUM = String.raw`[$€£₹]\s?[\d.,]+\s?(?:m|mn|mm|million|k|crore|cr)?\b`;
const STAGE = String.raw`(?:pre-?seed|seed|series a)`;
// "We raised $3M", "we've closed our seed", "excited to announce a $25M Series A": the poster's own round, stated outright.
const OWN_RAISE = new RegExp(
  String.raw`\b(?:we|i)(?:['’]ve| have)?(?: just| recently| officially)? (?:raised|closed|secured) (?:an? (?:new )?|our |my )?(?:${SUM}|(?:${SUM} )?${STAGE})`
  + String.raw`|\bannounc\w+ (?:that )?(?:we(?:['’]ve| have)? (?:raised|closed) |our |my |an? (?:new )?)[^.!\n]{0,60}?(?:${STAGE}|${SUM})`
  + String.raw`|\b(?:our|my) (?:${SUM} )?${STAGE}(?: round| funding| raise)?\b[^.!\n]{0,30}\b(?:is (?:closed|done|live|official)|led by)`, "i");
/** A name with spacing, punctuation and filler ("Labs", "HQ", "get…") removed, so "@legionhealth" is "Legion Health". */
const loose = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/labs?|hq|app|official|team|inc|^get|^use|^try|ai$/g, "");
const sameLoose = (a: string, b: string) => loose(a).length >= 3 && loose(b).length >= 3 && (loose(a).includes(loose(b)) || loose(b).includes(loose(a)));
const NAMED_RAISE = new RegExp(String.raw`^(?:[^.!\n]{0,30}?:\s*)?(.{2,40}?)\s+(?:has |have |just )?(?:raised|closed|secured) (?:an? (?:new )?)?(?:${SUM}|(?:${SUM} )?${STAGE})`, "i");
/** "Acme has raised $17M", opening a post by Acme's founder or by Acme itself. */
function namedRaise(company: string, opening: string) {
  const match = NAMED_RAISE.exec(opening);
  return match && sameLoose(match[1]!, company) ? match : null;
}
// The announcement has to open the post: a round mentioned further down is usually background.
const OPENING = 240;
// Past rounds, other people's rounds, advice, and funds raising from their own investors.
const NOT_OWN = /\b(?:how (?:we|i|to)|when (?:we|i) raised|years? ago|months? ago|last (?:year|month|week)|back (?:in|then)|in (?:20\d\d|january|february|march|april|may|june|july|august|september|october|november|december)\b|first time|lessons?|tips\b|if (?:you|we)\b|should (?:you|we)|talked to|told me|a founder|congrat\w*|before we raised|after we raised|since we raised|fund [iv1-9]+\b|first close|our lps?\b|\b(?:arr|mrr)\b|valuation was)\b/i;
const PERSONAL = /\b(?:i|my|me|founder|ceo|cto|investor|partner at|vc|engineer|dad|mom|husband|wife)\b/i;
const INVESTOR = /\b(?:investor|investing|partner at|principal at|vc at|venture partner|angel investor|general partner|solo gp)\b/i;
const ROLE = String.raw`(?:co-?founder(?: (?:&|and) c[et]o)?|founder(?: (?:&|and) ceo)?|c[et]o(?: (?:&|and) co-?founder)?|building|founding \w+)`;
const squash = (value: string) => value.replace(/\s+/g, " ").trim();

/** The company a founder's bio or post names: "Founder @acme", "Co-founder @ Acme Labs", "CEO of Acme", "building Acme". */
function companyOf(bio: string, text: string) {
  const tagged = new RegExp(String.raw`${ROLE}\s*(?:of|at)?\s*@([A-Za-z0-9_]{2,20})`, "i").exec(bio)?.[1]
    // "Building intelligent robotics @acme"
    ?? /\bbuilding [^@|.·]{0,40}@([A-Za-z0-9_]{2,20})/i.exec(bio)?.[1];
  if (tagged) return { name: tagged, handle: tagged };
  const named = new RegExp(String.raw`(?:[Cc]o-?[Ff]ounder|[Ff]ounder|CEO|CTO)(?: (?:&|and) \w+)?\s*(?:of|at|@|,)\s+([A-Z][\w&-]*(?:\.[a-z]{2,4})?(?:\s[A-Z][\w&-]*){0,2})`).exec(bio)?.[1]
    ?? /\b[Bb]uilding\s+([A-Z][\w&-]*(?:\.[a-z]{2,4})?(?:\s[A-Z][\w&-]*)?)/.exec(bio)?.[1];
  if (named) return { name: named.replace(/[.,]$/, ""), handle: null };
  // "Today @acme raised..." in the post itself, when the bio is silent.
  const inText = /@([A-Za-z0-9_]{2,20})\s+(?:has\s+)?(?:raised|closed)\b/i.exec(text)?.[1];
  return inText ? { name: inText, handle: inText } : null;
}

/**
 * A handle is not how a company writes its name. When the post spells it out ("Sunrise Robotics",
 * "@PetualAI"), that spelling is used, so the round merges with the same company found in the news.
 */
function properName(name: string, text: string) {
  // Written right beside the handle: "Sunrise Robotics (@sunrisebots)".
  const at = text.toLowerCase().indexOf(`(@${name.toLowerCase()})`);
  const beside = at > 0 ? /([A-Z][\w&-]*(?: [A-Z][\w&-]*){0,2})\s*$/.exec(text.slice(0, at))?.[1] : undefined;
  if (beside) return beside;
  // Otherwise a capitalised phrase that is the same name with its spaces and casing put back.
  const close = (a: string, b: string) => {
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    return same >= 6 && same >= 0.8 * Math.min(a.length, b.length);
  };
  const spelled = [...text.matchAll(/@?[A-Z][\w&-]*(?: [A-Z][\w&-]*){0,2}/g)].map((m) => m[0].replace(/^@/, ""))
    .find((candidate) => loose(candidate) === loose(name) || close(loose(candidate), loose(name)));
  return spelled ?? name;
}

export type Announcement = { company: FundedCompany; handle: string; kind: "founder" | "company"; companyHandle: string | null };
export type AnnouncementVerdict = { announcement: Announcement } | { dropped: string };

/** Decides whether a post is a founder or company announcing its own early round. */
export function judgeAnnouncement(tweet: Tweet, now: Date, stages: Stage[] = EARLY_STAGES): AnnouncementVerdict {
  const author = tweet.author ?? {};
  const handle = author.userName ?? "";
  const name = squash(author.name ?? "");
  const bio = squash(author.profile_bio?.description ?? author.description ?? "");
  const text = tweet.text ?? "";
  const url = tweet.url ?? tweet.twitterUrl ?? "";
  const posted = Date.parse(tweet.createdAt ?? "");
  if (!tweet.id || !handle || !url.startsWith("https://") || !Number.isFinite(posted)) return { dropped: "incomplete post" };
  if (author.isAutomated || JOB_ACCOUNT.test(`${handle} ${name}`)) return { dropped: "news or job account" };
  // A company's own account: its handle is its name, or its bio describes a company, and nothing in it describes
  // a person. A handle that is simply someone's first and last name ("Harry Stebbings") is a person.
  const personName = /^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u.test(name) && !/\b(?:labs?|ai|health|robotics|systems|technologies|bio|capital|studio)\b/i.test(name);
  const isCompany = !PERSONAL.test(bio) && !personName && (sameLoose(name, handle) || /^we\b|\b(?:platform|company|the (?:first|leading|fastest))\b/i.test(bio));
  const isFounder = FOUNDER_BIO.test(bio) && /\b(?:co-?founder|founder|ceo|cto|building)\b/i.test(bio);
  if (!isCompany && !isFounder) return { dropped: "poster is not a founder or the company" };
  if (!isCompany && INVESTOR.test(bio) && !/\b(?:co-?founder|founder) (?:of|at|@)/i.test(bio)) return { dropped: "poster is an investor" };
  const named = isCompany ? { name: name.replace(/\s*[|·(].*$/, "").trim(), handle } : companyOf(bio, text);
  if (!named || companyKey(named.name).length < 2) return { dropped: "company not named" };
  const opening = text.slice(0, OPENING);
  const raise = OWN_RAISE.exec(opening) ?? namedRaise(named.name, opening);
  if (!raise) return { dropped: "not a first-person raise" };
  // What comes before the announcement, and just after it, must not make it a memory, a quotation or advice.
  const lead = text.slice(0, raise.index + raise[0].length + 40);
  if (NOT_OWN.test(lead) || /[“"]/.test(text.slice(0, raise.index))) return { dropped: "about a past round, advice or someone else" };
  // The round and the sum are read from the announcement itself, not from the rest of the post.
  const said = text.slice(raise.index, raise.index + raise[0].length + 60);
  const stage = stageFromText(said) ?? "unknown";
  const amounts = findAmounts(said);
  const amountUsd = amounts[0]?.usdMn ?? null;
  if (stage === "unknown" && amountUsd === null) return { dropped: "no round or amount stated" };
  if (stage !== "unknown" && !stages.includes(stage)) return { dropped: `stage ${stage} not wanted` };
  if (amountUsd !== null && amountUsd > (stage === "unknown" ? 15 : EARLY_ROUND_MAX_USD_MN)) return { dropped: "amount too large for an early round" };
  // The amount as written, lifted from where the parser found it.
  const amount = amounts[0] ? squash(said.slice(amounts[0].index, amounts[0].index + 24)).match(/^[^\s]+(?:\s(?:million|billion|crore|mn|m|k|usd|eur|gbp|euros?|dollars?)\b)?/i)?.[0] ?? null : null;
  const place = (author.location ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  const country = place.find((part) => regionOf(part) !== "unknown") ?? null;
  // A name taken from a handle is respelled from the post; a name the bio or account spells out is kept.
  const company = !isCompany && named.handle === named.name ? properName(named.name, text) : named.name;
  return {
    announcement: {
      handle, kind: isCompany ? "company" : "founder", companyHandle: named.handle,
      company: {
        company, key: companyKey(company), whatItDoes: null, stage, amount, amountUsdMn: amount ? amountUsdMn(amount) ?? amountUsd : amountUsd, investors: [],
        founders: isCompany ? [] : [name], sector: "other", announcedOn: new Date(posted).toISOString().slice(0, 10), city: country ? null : place[0] ?? null, country, region: regionOf(country), website: null,
        quote: squash(text).slice(0, 400), sourceUrl: url, sourceTitle: `@${handle} on X`, publishedDate: new Date(posted).toISOString(),
        sources: [{ kind: "x", url, title: `@${handle} on X`, seenAt: now.toISOString() }],
      },
    },
  };
}

export type AnnounceResult = { requests: number; posts: number; kept: Announcement[]; fresh: FundedCompany[]; updated: FundedCompany[]; accountsLearned: number; dropped: Record<string, number>; failures: string[] };

/**
 * Searches X for founders announcing rounds, stores each as a sighting, and remembers the poster's
 * account for the company so the hiring agent can read it directly.
 */
export async function runAnnouncements(
  providers: XProviders, radar: RadarStore, accounts: XAccountStore, options: { days?: number; pages?: number; now?: Date } = {},
): Promise<AnnounceResult> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (options.days ?? 3) * 86_400_000);
  const result: AnnounceResult = { requests: 0, posts: 0, kept: [], fresh: [], updated: [], accountsLearned: 0, dropped: {}, failures: [] };
  const tweets = new Map<string, Tweet>();
  for (const query of announcementQueries(since)) {
    let cursor = "";
    for (let page = 0; page < (options.pages ?? 3); page++) {
      try {
        result.requests++;
        const found = await providers.search(query, cursor);
        for (const tweet of found.tweets) if (tweet.id && !tweets.has(tweet.id)) tweets.set(tweet.id, tweet);
        if (!found.nextCursor || !found.tweets.length) break;
        cursor = found.nextCursor;
      } catch (error) {
        result.failures.push(`${query.slice(0, 50)}: ${(error as Error).message.slice(0, 100)}`);
        break;
      }
    }
  }
  result.posts = tweets.size;
  const seen = new Set<string>();
  for (const tweet of tweets.values()) {
    const verdict = judgeAnnouncement(tweet, now);
    if ("dropped" in verdict) {
      result.dropped[verdict.dropped] = (result.dropped[verdict.dropped] ?? 0) + 1;
      continue;
    }
    const { company, handle, kind, companyHandle } = verdict.announcement;
    if (seen.has(company.key)) continue;
    seen.add(company.key);
    result.kept.push(verdict.announcement);
    const outcome = radar.upsert(company, now);
    if (outcome.status === "new") result.fresh.push(company);
    else if (outcome.status === "updated") result.updated.push(outcome.company);
    // The poster's own words tie the account to the company: evidence enough to read it for hiring posts.
    const key = outcome.company.key;
    const known = accounts.get(key) ?? { key, company: outcome.company.company, accounts: [], checkedAt: now.toISOString() };
    const add = (h: string, k: "founder" | "company", person: string, followers: number, evidence: string) => {
      if (known.accounts.some((a) => a.handle.toLowerCase() === h.toLowerCase())) return;
      known.accounts.push({ handle: h, name: person, kind: k, followers, evidence });
      result.accountsLearned++;
    };
    add(handle, kind, tweet.author?.name ?? handle, tweet.author?.followers ?? 0, `announced the round: ${company.sourceUrl}`);
    if (companyHandle && companyHandle.toLowerCase() !== handle.toLowerCase()) add(companyHandle, "company", outcome.company.company, 0, `named by the founder who announced the round: ${company.sourceUrl}`);
    accounts.save(known);
  }
  return result;
}
