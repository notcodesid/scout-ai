// SEC Form D collector: `bun run filings [--days 3]`
// Reads recent US Form D filings and keeps the ones that look like early startup rounds.
// Env: SEC_CONTACT_EMAIL (required by the SEC for automated requests), SCOUT_DB.
import { RadarStore } from "./radar.ts";
import { liveSecProviders, runSec } from "./sec.ts";

const args = process.argv.slice(2);
const days = Number(args.includes("--days") ? args[args.indexOf("--days") + 1] : 3);
if (!Number.isFinite(days) || days < 1 || days > 30) throw new Error("--days must be between 1 and 30");
const store = new RadarStore(process.env.SCOUT_DB?.trim() || ".data/radar.db");
const started = Date.now();
const result = await runSec(liveSecProviders(), store, { days });
store.close();
console.log(`${result.listed} filings listed, ${result.skipped} already read, ${result.read} downloaded: ${result.kept.length} early rounds (${result.fresh.length} new, ${result.updated.length} added detail to a known company). ${Math.round((Date.now() - started) / 1000)}s.`);
console.log(`Not kept: ${JSON.stringify(result.dropped)}\n`);
for (const c of result.fresh) {
  console.log(`- ${c.company} | ${c.amount} | ${c.sector} | ${[c.city, c.country].filter(Boolean).join(", ")} | first sale ${c.announcedOn ?? "not stated"}\n  executives: ${c.founders.join(", ") || "none listed"}\n  ${c.sourceUrl}`);
}
for (const failure of result.failures) console.error(`failed: ${failure}`);
