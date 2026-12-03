// One X run: funded companies' accounts, founders seen hiring before, then keyword search, merged into one list.
import { XAccountStore, runAccountLeads, runWatchLeads, tagFunded, type AccountRun, type FundedTarget } from "./accounts.ts";
import { XLeadStore, combineLeads, runXLeads, type XProviders, type XResult } from "./leads.ts";
import type { Lead, Tweet } from "./contracts.ts";

export type XRunOptions = { hours?: number; pages?: number; now?: Date; accounts?: boolean; keyword?: boolean; resolveLimit?: number };

export type XRun = {
  leads: Lead[];
  /** Leads not shown on any earlier run. */
  fresh: Lead[];
  accounts: AccountRun | null;
  watch: { watched: number; leads: number; requests: number };
  keyword: Pick<XResult, "requests" | "tweets" | "dropped"> & { leads: number } | null;
  /** Raw tweets from the keyword search and from known accounts, kept for re-judging and auditing. */
  raw: { keyword: Tweet[]; accounts: Tweet[] };
  failures: string[];
};

export async function runX(targets: FundedTarget[], providers: XProviders, leads: XLeadStore, accounts: XAccountStore, options: XRunOptions = {}): Promise<XRun> {
  const { hours = 72, pages = 5, now = new Date() } = options;
  const fromAccounts = options.accounts === false ? null : await runAccountLeads(targets, providers, accounts, { hours, now, resolveLimit: options.resolveLimit });
  const known = new Set(accounts.all().flatMap((c) => c.accounts.map((a) => a.handle.toLowerCase())));
  const fromWatch = await runWatchLeads(providers, accounts, { hours, now, skip: known });
  const keyword = options.keyword === false ? null : await runXLeads(providers, leads, { hours, pages, now, record: false });
  const all = combineLeads(fromAccounts?.leads ?? [], fromWatch.leads, (keyword?.leads ?? []).map((lead) => tagFunded(lead, targets, accounts.all())));
  // A founder caught by wording once is read directly from then on.
  for (const lead of keyword?.leads ?? []) if (lead.poster === "founder") accounts.watch(lead, now);
  return {
    leads: all,
    fresh: all.filter((lead) => leads.record(lead, now)),
    accounts: fromAccounts,
    watch: { watched: fromWatch.watched, leads: fromWatch.leads.length, requests: fromWatch.requests },
    keyword: keyword && { requests: keyword.requests, tweets: keyword.tweets, dropped: keyword.dropped, leads: keyword.leads.length },
    raw: { keyword: keyword?.raw ?? [], accounts: fromAccounts?.raw ?? [] },
    failures: [...(fromAccounts?.failures ?? []), ...fromWatch.failures, ...(keyword?.failures ?? [])],
  };
}
