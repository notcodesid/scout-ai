// X hiring leads: `bun run xleads [--hours 72] [--pages 5] [--no-radar] [--no-keyword] [--resolve-limit N] [--from tweets.json ...] [--all]`
// Finds recent "we're hiring" posts on X from founders and teams at Indian startups.
// Read-only: it searches and prints; it never replies, follows or messages anyone.
// Env: TWITTERAPI_KEY (twitterapi.io), XLEADS_DB (database path, default .data/radar.db),
// XLEADS_GAP_MS (pause between API calls, default 5500).
import { dirname, join } from "node:path";
import { HiringStore } from "../hiring/check.ts";
import { RadarStore } from "../radar/radar.ts";
import { XAccountStore, runAccountLeads, runWatchLeads, tagFunded, type FundedTarget } from "./accounts.ts";
import { XLeadStore, combineLeads, formatLead, leadsFromTweets, runXLeads, type XProviders } from "./leads.ts";
import type { Tweet } from "./contracts.ts";

function liveXProviders(): XProviders {
  const key = process.env.TWITTERAPI_KEY?.trim();
  if (!key) throw new Error("TWITTERAPI_KEY_REQUIRED");
  // The API allows few requests per second on small plans: space calls out and wait out a 429.
  const gap = Number(process.env.XLEADS_GAP_MS ?? 5500);
  let last = 0;
  return {
    async search(query, cursor) {
      const url = `https://api.twitterapi.io/twitter/tweet/advanced_search?${new URLSearchParams({ query, queryType: "Latest", cursor })}`;
      for (let attempt = 0; ; attempt++) {
        await Bun.sleep(Math.max(0, last + gap - Date.now()));
        last = Date.now();
        const response = await fetch(url, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(40_000) });
        if (response.status === 429 && attempt < 3) {
          await Bun.sleep(gap * (attempt + 1));
          continue;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = (await response.json()) as { tweets?: Tweet[]; has_next_page?: boolean; next_cursor?: string };
        return { tweets: body.tweets ?? [], nextCursor: body.has_next_page && body.next_cursor ? body.next_cursor : null };
      }
    },
  };
}

const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const hours = Number(value("--hours") ?? 72);
const pages = Number(value("--pages") ?? 5);
if (!Number.isFinite(hours) || hours < 1 || hours > 168) throw new Error("--hours must be between 1 and 168");
if (!Number.isInteger(pages) || pages < 1 || pages > 20) throw new Error("--pages must be between 1 and 20");

const dbPath = process.env.XLEADS_DB?.trim() || ".data/radar.db";
const store = new XLeadStore(dbPath);
const out = join(dirname(dbPath), "xleads-latest.json");
if (args.includes("--all")) {
  store.all().forEach((lead, i) => console.log(formatLead(lead, i) + "\n"));
} else if (args.includes("--from")) {
  // Re-judge tweets saved earlier, without spending API requests.
  const files = args.slice(args.indexOf("--from") + 1).filter((a) => !a.startsWith("--"));
  const tweets = new Map<string, Tweet>();
  for (const file of files) for (const tweet of (await Bun.file(file).json()) as Tweet[]) tweets.set(tweet.id, tweet);
  const { leads, dropped } = leadsFromTweets([...tweets.values()], new Date(), hours);
  const fresh = leads.filter((lead) => store.record(lead));
  await Bun.write(out, JSON.stringify({ leads, fresh, tweets: tweets.size, dropped }, null, 2));
  console.log(`${tweets.size} saved tweets: ${leads.length} leads (${fresh.length} new). Dropped: ${JSON.stringify(dropped)}\n`);
  leads.forEach((lead, i) => console.log(formatLead(lead, i) + "\n"));
} else {
  // 1. Accounts of companies the radar knows were funded. 2. Founders seen hiring before. 3. Keyword search.
  const providers = liveXProviders();
  const radar = new RadarStore(dbPath);
  const hiring = new HiringStore(dbPath);
  const targets: FundedTarget[] = radar.all().map((c) => ({
    key: c.key, company: c.company, founders: c.founders ?? [], website: hiring.get(c.key)?.website ?? c.website ?? null,
    stage: c.stage, amount: c.amount, sourceUrl: c.sourceUrl,
  }));
  radar.close();
  hiring.close();
  const accounts = new XAccountStore(dbPath);
  const failures: string[] = [];
  const fromAccounts = args.includes("--no-radar")
    ? null
    : await runAccountLeads(targets, providers, accounts, { hours, resolveLimit: Number(value("--resolve-limit") ?? 50) });
  const radarHandles = new Set(accounts.all().flatMap((c) => c.accounts.map((a) => a.handle.toLowerCase())));
  const fromWatch = await runWatchLeads(providers, accounts, { hours, skip: radarHandles });
  const keyword = args.includes("--no-keyword") ? null : await runXLeads(providers, store, { hours, pages, record: false });
  const leads = combineLeads(fromAccounts?.leads ?? [], fromWatch.leads, (keyword?.leads ?? []).map((lead) => tagFunded(lead, targets, accounts.all())));
  // A founder caught by wording once is read directly from then on.
  for (const lead of keyword?.leads ?? []) if (lead.poster === "founder") accounts.watch(lead);
  const fresh = leads.filter((lead) => store.record(lead));
  failures.push(...(fromAccounts?.failures ?? []), ...fromWatch.failures, ...(keyword?.failures ?? []));
  await Bun.write(out, JSON.stringify({ leads, fresh, accounts: accounts.all(), stages: { accounts: fromAccounts && { ...fromAccounts, raw: fromAccounts.raw.length, leads: fromAccounts.leads.length }, watch: { ...fromWatch, leads: fromWatch.leads.length }, keyword: keyword && { requests: keyword.requests, tweets: keyword.tweets, leads: keyword.leads.length, dropped: keyword.dropped } }, failures }, null, 2));
  if (keyword) await Bun.write(join(dirname(dbPath), "xleads-raw.json"), JSON.stringify(keyword.raw));
  if (fromAccounts) await Bun.write(join(dirname(dbPath), "xleads-accounts-raw.json"), JSON.stringify(fromAccounts.raw));
  if (fromAccounts) console.log(`Funded companies: ${targets.length} on the radar, ${fromAccounts.companiesWithAccounts} with X accounts found (${fromAccounts.accounts} accounts), ${fromAccounts.leads.length} hiring posts from them. ${fromAccounts.requests} searches.`);
  console.log(`Watch list: ${fromWatch.watched} founders, ${fromWatch.leads.length} hiring posts.`);
  if (keyword) console.log(`Keyword search: ${keyword.requests} searches, ${keyword.tweets} tweets, ${keyword.leads.length} leads. Dropped: ${JSON.stringify(keyword.dropped)}`);
  console.log(`\n${leads.length} leads in all (${fresh.length} new, ${leads.filter((l) => l.funded).length} at funded companies).\n`);
  leads.forEach((lead, i) => console.log(formatLead(lead, i) + "\n"));
  for (const failure of failures) console.error(`failed: ${failure}`);
  accounts.close();
  console.log(`Full result: ${out}`);
}
store.close();
