// The daily run: the funding agent, then the hiring agent on X.
// Each stage builds its own providers, so a missing key or spent quota stops that stage only.
import { RadarStore, runRadar, type RadarProviders } from "../radar/radar.ts";
import { runSec, type SecProviders } from "../radar/sec.ts";
import { XAccountStore, fundedTargets } from "../x/accounts.ts";
import { runAnnouncements } from "../x/announce.ts";
import { XLeadStore, type XProviders } from "../x/leads.ts";
import { runX } from "../x/run.ts";
import { findWebsite, type ReadTitle } from "../website.ts";
import { buildReport, type Report, type ReportOptions } from "./report.ts";

export type Stores = { radar: RadarStore; leads: XLeadStore; accounts: XAccountStore };

export function openStores(path = process.env.SCOUT_DB?.trim() || ".data/radar.db"): Stores & { close(): void } {
  const stores = { radar: new RadarStore(path), leads: new XLeadStore(path), accounts: new XAccountStore(path) };
  return { ...stores, close: () => Object.values(stores).forEach((store) => store.close()) };
}

export type DailyProviders = { radar: () => RadarProviders; filings: () => SecProviders; x: () => XProviders; /** Reads a page title, for confirming a company's website. */ site: ReadTitle };

export type DailyOptions = ReportOptions & {
  /** How far back the funding agent reads news. */
  radarDays?: number;
  /** How far back it reads US filings. */
  filingDays?: number;
  /** At most this many companies get a website lookup per run. */
  limit?: number;
  xPages?: number;
  skip?: ("radar" | "filings" | "announcements" | "websites" | "x")[];
  log?: (line: string) => void;
};

export type StageNote = { stage: "radar" | "filings" | "announcements" | "websites" | "x"; ok: boolean; note: string };
export type DailyResult = { report: Report; stages: StageNote[]; failures: string[] };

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

  await stage("filings", async () => {
    const result = await runSec(providers.filings(), stores.radar, { days: options.filingDays ?? 3, now });
    failures.push(...result.failures.map((f) => `filings: ${f}`));
    return `${result.listed} US filings listed, ${result.read} read, ${result.kept.length} early rounds (${result.fresh.length} new)`;
  });

  await stage("announcements", async () => {
    const result = await runAnnouncements(providers.x(), stores.radar, stores.accounts, { days: options.filingDays ?? 3, now });
    failures.push(...result.failures.map((f) => `announcements: ${f}`));
    return `${result.posts} posts read, ${result.kept.length} founder announcements (${result.fresh.length} new), ${result.accountsLearned} X accounts learned`;
  });

  // A company's website is how its X account is proven, so it is looked up once for each new company.
  await stage("websites", async () => {
    const missing = stores.radar.all().filter((c) => !c.website).slice(0, options.limit ?? 20);
    let found = 0;
    for (const { firstSeen: _firstSeen, ...company } of missing) {
      const website = await findWebsite(company, providers.site);
      if (!website) continue;
      stores.radar.update({ ...company, website });
      found++;
    }
    return `${found} of ${missing.length} missing websites found`;
  });

  await stage("x", async () => {
    const run = await runX(fundedTargets(stores.radar), providers.x(), stores.leads, stores.accounts, { hours: options.leadHours ?? 72, pages: options.xPages ?? 3, now, resolveLimit: options.limit ?? 15 });
    failures.push(...run.failures.map((f) => `x: ${f}`));
    return `${run.leads.length} hiring posts (${run.fresh.length} new, ${run.leads.filter((l) => l.funded).length} at funded companies)`;
  });

  return { report: buildReport(stores, options), stages, failures };
}
