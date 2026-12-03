// The daily run: the funding agent, then the hiring agent (LinkedIn check on funded companies, then X).
// Each stage builds its own providers, so a missing key or spent quota stops that stage only.
import { HiringStore, checkHiring, hiringScore, type HiringProviders } from "../hiring/check.ts";
import type { Target } from "../hiring/contracts.ts";
import type { FundedCompany } from "../radar/contracts.ts";
import { RadarStore, runRadar, type RadarProviders } from "../radar/radar.ts";
import { XAccountStore, fundedTargets } from "../x/accounts.ts";
import { XLeadStore, type XProviders } from "../x/leads.ts";
import { runX } from "../x/run.ts";
import { buildReport, type Report, type ReportOptions } from "./report.ts";

export type Stores = { radar: RadarStore; hiring: HiringStore; leads: XLeadStore; accounts: XAccountStore };

export function openStores(path = process.env.SCOUT_DB?.trim() || ".data/radar.db"): Stores & { close(): void } {
  const stores = { radar: new RadarStore(path), hiring: new HiringStore(path), leads: new XLeadStore(path), accounts: new XAccountStore(path) };
  return { ...stores, close: () => Object.values(stores).forEach((store) => store.close()) };
}

export type DailyProviders = { radar: () => RadarProviders; hiring: () => HiringProviders; x: () => XProviders };

export type DailyOptions = ReportOptions & {
  /** How far back the funding agent reads news. */
  radarDays?: number;
  /** Funded companies are re-checked for hiring posts only after this many hours. */
  recheckHours?: number;
  /** At most this many companies get a hiring check per run. */
  limit?: number;
  xPages?: number;
  skip?: ("radar" | "hiring" | "x")[];
  log?: (line: string) => void;
};

export type StageNote = { stage: "radar" | "hiring" | "x"; ok: boolean; note: string };
export type DailyResult = { report: Report; stages: StageNote[]; failures: string[] };

export const toTarget = (c: FundedCompany): Target => ({
  company: c.company, whatItDoes: c.whatItDoes ?? null, city: c.city ?? null, website: c.website ?? null, founders: c.founders ?? [], sector: c.sector ?? null,
});

export async function runDaily(stores: Stores, providers: DailyProviders, options: DailyOptions = {}): Promise<DailyResult> {
  const now = options.now ?? new Date();
  const log = options.log ?? (() => undefined);
  const stages: StageNote[] = [];
  const failures: string[] = [];
  const stage = async (name: StageNote["stage"], work: () => Promise<string>) => {
    if (options.skip?.includes(name)) return void stages.push({ stage: name, ok: true, note: "skipped" });
    try {
      stages.push({ stage: name, ok: true, note: await work() });
    } catch (error) {
      // One stage failing must not lose the others: the report is built from whatever is stored.
      const message = (error as Error).message.slice(0, 160);
      failures.push(`${name}: ${message}`);
      stages.push({ stage: name, ok: false, note: `failed: ${message}` });
    }
    log(`${name}: ${stages.at(-1)!.note}`);
  };

  await stage("radar", async () => {
    const result = await runRadar(providers.radar(), stores.radar, { days: options.radarDays ?? 14, now });
    failures.push(...result.failures.map((f) => `radar: ${f}`));
    return `${result.articles} articles read, ${result.companies.length} verified rounds, ${result.fresh.length} new`;
  });

  await stage("hiring", async () => {
    const recheck = (options.recheckHours ?? 20) * 3_600_000;
    const due = stores.radar.all().filter((c) => {
      const earlier = stores.hiring.get(c.key);
      return !earlier || now.getTime() - Date.parse(earlier.checkedAt) > recheck;
    });
    const batch = due.slice(0, options.limit ?? 20);
    if (!batch.length) return "every funded company was checked recently";
    const live = providers.hiring();
    let withPosts = 0;
    for (const company of batch) {
      const result = await checkHiring(toTarget(company), live, { now, days: options.postDays ?? 14 });
      const earlier = stores.hiring.get(company.key);
      failures.push(...result.failures.map((f) => `${company.company}: ${f}`));
      // A lookup that failed part-way must not wipe evidence an earlier run found.
      if (!(earlier && result.failures.length && hiringScore(result) < hiringScore(earlier))) stores.hiring.save(result);
      if (result.posts.length) withPosts++;
      log(`  checked ${company.company}: ${result.posts.length} hiring posts`);
    }
    return `${batch.length} funded companies checked, ${withPosts} with hiring posts${due.length > batch.length ? `, ${due.length - batch.length} waiting for the next run` : ""}`;
  });

  await stage("x", async () => {
    const run = await runX(fundedTargets(stores.radar, stores.hiring), providers.x(), stores.leads, stores.accounts, { hours: options.leadHours ?? 72, pages: options.xPages ?? 5, now });
    failures.push(...run.failures.map((f) => `x: ${f}`));
    return `${run.leads.length} hiring posts (${run.fresh.length} new, ${run.leads.filter((l) => l.funded).length} at funded companies)`;
  });

  return { report: buildReport(stores, options), stages, failures };
}
