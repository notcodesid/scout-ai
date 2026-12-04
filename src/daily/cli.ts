// Daily run: `bun run daily [--skip radar,filings,announcements,websites,contacts,x] [--stored] [--chat] [--regions europe,india] [--remote] [--funded-days 30] [--lead-hours 72] [--limit 20]`
// Runs the funding agent and the hiring agent, then prints who got funded and who is hiring.
// Read-only: it searches and prints; it never contacts anyone.
import { dirname, join } from "node:path";
import { liveRadarProviders } from "../radar/providers.ts";
import { liveSecProviders } from "../radar/sec.ts";
import { readTitle } from "../website.ts";
import { liveXProviders } from "../x/providers.ts";
import { REGIONS, type Region } from "../radar/contracts.ts";
import { openStores, runDaily, type DailyOptions } from "./pipeline.ts";
import { buildReport, reportMessages, reportText } from "./report.ts";

const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const number = (name: string, fallback: number, min: number, max: number) => {
  const n = Number(value(name) ?? fallback);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return n;
};
const skip = (value("--skip") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const unknown = skip.find((s) => !["radar", "filings", "announcements", "websites", "contacts", "x"].includes(s));
if (unknown) throw new Error(`--skip takes radar, filings, announcements, websites, contacts and/or x, not "${unknown}"`);

const regions = (value("--regions") ?? "").split(",").map((r) => r.trim()).filter(Boolean);
const badRegion = regions.find((r) => !(REGIONS as readonly string[]).includes(r));
if (badRegion) throw new Error(`--regions takes ${REGIONS.join(", ")}; not "${badRegion}"`);

const options: DailyOptions = {
  regions: regions as Region[],
  remote: args.includes("--remote"),
  fundedDays: number("--funded-days", 30, 1, 180),
  leadHours: number("--lead-hours", 72, 1, 168),
  limit: number("--limit", 20, 1, 100),
  skip: skip as DailyOptions["skip"],
  log: (line) => console.error(line),
};
const dbPath = process.env.SCOUT_DB?.trim() || ".data/radar.db";
const stores = openStores(dbPath);
// --stored: show what is already collected, with no searches.
const result = args.includes("--stored")
  ? { report: buildReport(stores, options), stages: [], failures: [] }
  : await runDaily(stores, { radar: liveRadarProviders, filings: liveSecProviders, x: liveXProviders, site: readTitle }, options);
stores.close();

const text = reportText(result.report);
await Bun.write(join(dirname(dbPath), "report-latest.txt"), text);
await Bun.write(join(dirname(dbPath), "report-latest.json"), JSON.stringify(result, null, 2));
console.log(text);
if (args.includes("--chat")) console.log(`\n--- as chat messages ---\n\n${reportMessages(result.report).join("\n\n---\n\n")}`);
for (const failure of result.failures) console.error(`failed: ${failure}`);
