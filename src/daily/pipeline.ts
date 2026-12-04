// The daily run: the funding agent, then the hiring agent on X.
// Each stage builds its own providers, so a missing key or spent quota stops that stage only.
import { RadarStore, runRadar, type RadarProviders } from "../radar/radar.ts";
import { runSec, type SecProviders } from "../radar/sec.ts";
import { XAccountStore, fundedTargets } from "../x/accounts.ts";
import { runAnnouncements } from "../x/announce.ts";
import { XLeadStore, type XProviders } from "../x/leads.ts";
import { runX } from "../x/run.ts";
import { findCompanyWebsite, type FetchHtml, type ReadTitle } from "../website.ts";
import { ContactStore, fetchPage, findContacts, hasMail, type FetchPage, type HasMail } from "../contact.ts";
import { companyKey } from "../radar/contracts.ts";
import { buildReport, type Report, type ReportOptions } from "./report.ts";

export type Stores = { radar: RadarStore; leads: XLeadStore; accounts: XAccountStore; contacts: ContactStore };

export function openStores(path = process.env.SCOUT_DB?.trim() || ".data/radar.db"): Stores & { close(): void } {
  const stores = { radar: new RadarStore(path), leads: new XLeadStore(path), accounts: new XAccountStore(path), contacts: new ContactStore(path) };
  return { ...stores, close: () => Object.values(stores).forEach((store) => store.close()) };
}

export type DailyProviders = { radar: () => RadarProviders; filings: () => SecProviders; x: () => XProviders; /** Reads a page title, for confirming a company's website. */ site: ReadTitle; /** Reads a whole page (articles, company sites). */ page?: FetchHtml; /** Reads company pages for emails, and checks a domain takes mail. */ contacts?: { page: FetchPage; hasMail: HasMail } };

export type DailyOptions = ReportOptions & {
  /** How far back the funding agent reads news. */
  radarDays?: number;
  /** How far back it reads US filings. */
  filingDays?: number;
  /** At most this many companies get a website lookup per run. */
  limit?: number;
  xPages?: number;
  skip?: ("radar" | "filings" | "announcements" | "websites" | "contacts" | "x")[];
  log?: (line: string) => void;
};

export type StageNote = { stage: "radar" | "filings" | "announcements" | "websites" | "contacts" | "x"; ok: boolean; note: string };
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
      const website = await findCompanyWebsite(company, providers.site, providers.page);
      if (!website) continue;
      stores.radar.update({ ...company, website });
      found++;
    }
    return `${found} of ${missing.length} missing websites found`;
  });

  // How to reach each recently funded company: emails its site publishes, or a founder's likely one.
  // A site is read again only when its website changed or two weeks have passed.
  await stage("contacts", async () => {
    const now = options.now ?? new Date();
    const recent = stores.radar.all().filter((c) => c.website && now.getTime() - Date.parse(c.announcedOn ?? c.publishedDate ?? c.firstSeen) <= (options.fundedDays ?? 30) * 86_400_000);
    const due = recent.filter((c) => {
      const known = stores.contacts.get(companyKey(c.company));
      return !known || known.website !== c.website || now.getTime() - Date.parse(known.checkedAt) > 14 * 86_400_000;
    }).slice(0, (options.limit ?? 20) * 2);
    const tools = providers.contacts ?? { page: fetchPage, hasMail };
    let emails = 0;
    let guesses = 0;
    for (const company of due) {
      const found = await findContacts(company, tools.page, tools.hasMail, now);
      stores.contacts.save(companyKey(company.company), found);
      if (found.emails.length) emails++;
      else if (found.guesses.length) guesses++;
    }
    return `${due.length} company sites read: ${emails} with published emails, ${guesses} more with a likely founder address`;
  });

  await stage("x", async () => {
    const run = await runX(fundedTargets(stores.radar), providers.x(), stores.leads, stores.accounts, { hours: options.leadHours ?? 72, pages: options.xPages ?? 3, now, resolveLimit: options.limit ?? 15 });
    failures.push(...run.failures.map((f) => `x: ${f}`));
    return `${run.leads.length} hiring posts (${run.fresh.length} new, ${run.leads.filter((l) => l.funded).length} at funded companies)`;
  });

  return { report: buildReport(stores, options), stages, failures };
}
