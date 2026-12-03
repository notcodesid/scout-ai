// X hiring leads: `bun run xleads [--hours 72] [--pages 5] [--no-radar] [--no-keyword] [--resolve-limit N] [--from tweets.json ...] [--all]`
// Finds recent "we're hiring" posts on X from founders and teams at Indian startups.
// Read-only: it searches and prints; it never replies, follows or messages anyone.
// Env: TWITTERAPI_KEY (twitterapi.io), XLEADS_DB (database path, default .data/radar.db),
// XLEADS_GAP_MS (pause between API calls, default 5500).
import { dirname, join } from "node:path";
import { HiringStore } from "../hiring/check.ts";
import { RadarStore } from "../radar/radar.ts";
import { XAccountStore, fundedTargets } from "./accounts.ts";
import { XLeadStore, formatLead, leadsFromTweets } from "./leads.ts";
import { liveXProviders } from "./providers.ts";
import { runX } from "./run.ts";
import type { Tweet } from "./contracts.ts";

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
  const radar = new RadarStore(dbPath);
  const hiring = new HiringStore(dbPath);
  const targets = fundedTargets(radar, hiring);
  radar.close();
  hiring.close();
  const accounts = new XAccountStore(dbPath);
  const run = await runX(targets, liveXProviders(), store, accounts, {
    hours, pages, accounts: !args.includes("--no-radar"), keyword: !args.includes("--no-keyword"), resolveLimit: Number(value("--resolve-limit") ?? 50),
  });
  const { raw, ...summary } = run;
  await Bun.write(out, JSON.stringify({ ...summary, accounts: run.accounts && { ...run.accounts, raw: undefined, leads: run.accounts.leads.length }, knownAccounts: accounts.all() }, null, 2));
  if (run.keyword) await Bun.write(join(dirname(dbPath), "xleads-raw.json"), JSON.stringify(raw.keyword));
  if (run.accounts) await Bun.write(join(dirname(dbPath), "xleads-accounts-raw.json"), JSON.stringify(raw.accounts));
  if (run.accounts) console.log(`Funded companies: ${targets.length} on the radar, ${run.accounts.companiesWithAccounts} with X accounts found (${run.accounts.accounts} accounts), ${run.accounts.leads.length} hiring posts from them. ${run.accounts.requests} searches.`);
  console.log(`Watch list: ${run.watch.watched} founders, ${run.watch.leads} hiring posts.`);
  if (run.keyword) console.log(`Keyword search: ${run.keyword.requests} searches, ${run.keyword.tweets} tweets, ${run.keyword.leads} leads. Dropped: ${JSON.stringify(run.keyword.dropped)}`);
  console.log(`\n${run.leads.length} leads in all (${run.fresh.length} new, ${run.leads.filter((l) => l.funded).length} at funded companies).\n`);
  run.leads.forEach((lead, i) => console.log(formatLead(lead, i) + "\n"));
  for (const failure of run.failures) console.error(`failed: ${failure}`);
  accounts.close();
  console.log(`Full result: ${out}`);
}
store.close();
