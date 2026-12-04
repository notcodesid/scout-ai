// What Scout tells the user: who got funded, and who is hiring. Built only from what the two
// agents stored, so it is safe to build from the message loop: no network, no model.
import type { FundedCompany, Region } from "../radar/contracts.ts";
import type { RadarStore } from "../radar/radar.ts";
import { rankLeads, type XLeadStore } from "../x/leads.ts";
import type { Lead } from "../x/contracts.ts";

export type Funded = FundedCompany & { firstSeen: string };
export type Report = {
  generatedAt: string;
  fundedDays: number;
  leadHours: number;
  /** The regions the report was narrowed to; empty means everywhere. */
  regions: Region[];
  /** Rounds announced inside the window, newest first. */
  funded: Funded[];
  /** Fresh hiring posts found on X, funded companies and founders first. */
  leads: Lead[];
};

export type ReportOptions = {
  now?: Date; fundedDays?: number; leadHours?: number;
  /** Only these parts of the world. Empty or missing means everywhere. */
  regions?: Region[];
  /** With `regions`: also keep hiring posts that say the job is remote, wherever the poster is. */
  remote?: boolean;
};

const when = (c: Funded) => Date.parse(c.announcedOn ?? "") || Date.parse(c.publishedDate ?? "") || Date.parse(c.firstSeen);

export function buildReport(stores: { radar: RadarStore; leads: XLeadStore }, options: ReportOptions = {}): Report {
  const now = options.now ?? new Date();
  const fundedDays = options.fundedDays ?? 30;
  const leadHours = options.leadHours ?? 72;
  const all = stores.radar.all() as Funded[];
  const regions = options.regions ?? [];
  const inRegion = (region: Region | undefined) => !regions.length || regions.includes(region ?? "unknown");
  const funded = all.filter((c) => now.getTime() - when(c) <= fundedDays * 86_400_000 && inRegion(c.region)).sort((a, b) => when(b) - when(a));
  // Stored leads carry the age they had when found; it is recomputed against now.
  const leads = rankLeads(
    stores.leads.all()
      .map((lead) => ({ ...lead, hoursOld: Math.round(((now.getTime() - Date.parse(lead.postedAt)) / 3_600_000) * 10) / 10 }))
      .filter((lead) => lead.hoursOld <= leadHours && (inRegion(lead.region) || (!!options.remote && lead.remote))),
  );
  return { generatedAt: now.toISOString(), fundedDays, leadHours, regions, funded, leads };
}

const day = (iso: string | null | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
const stage = (s: string) => (s === "unknown" ? "stage not stated" : s);
const age = (hours: number) => (hours < 48 ? `${Math.max(1, Math.round(hours))}h ago` : `${Math.round(hours / 24)} days ago`);

/** One funded company, as a short block of plain text. */
export function fundedBlock(c: Funded) {
  return [
    `${c.company} — ${stage(c.stage)}${c.amount ? `, ${c.amount}` : ""}${[c.city, c.country].filter(Boolean).length ? `, ${[c.city, c.country].filter(Boolean).join(", ")}` : ""}`,
    c.whatItDoes ?? "",
    c.founders?.length ? `Founders: ${c.founders.join(", ")}` : "",
    c.investors?.length ? `Investors: ${c.investors.slice(0, 3).join(", ")}` : "",
    `${day(c.announcedOn ?? c.publishedDate) ? `${day(c.announcedOn ?? c.publishedDate)} · ` : ""}${c.sourceUrl}`,
  ].filter(Boolean).join("\n");
}

/** One hiring post from X, as a short block of plain text. */
export function leadBlock(lead: Lead) {
  const who = lead.poster === "founder" ? "founder" : lead.poster === "team" ? "team" : "shared by someone else";
  const apply = [...lead.emails, lead.dmOpen ? "DM" : "", ...lead.links.slice(0, 1)].filter(Boolean).join(" · ");
  return [
    `${lead.role ?? "Hiring"}${lead.company ? ` at ${lead.company}` : ""}`,
    `@${lead.handle} (${who}) · ${age(lead.hoursOld)} · ${lead.likes} likes`,
    [lead.place, lead.remote ? "remote" : ""].filter(Boolean).join(" · "),
    lead.funded ? `Funded: ${lead.funded.amount ?? "undisclosed"} (${stage(lead.funded.stage)})` : "",
    apply ? `Apply: ${apply}` : "",
    lead.url,
  ].filter(Boolean).join("\n");
}

export type Topic = "funded" | "hiring" | "all";

const REGION_NAMES: Record<Region, string> = {
  "north-america": "North America", europe: "Europe", india: "India", asia: "Asia", "middle-east": "the Middle East", africa: "Africa",
  "latin-america": "Latin America", oceania: "Australia and New Zealand", unknown: "places not stated",
};
export const regionName = (region: Region) => REGION_NAMES[region];

const LIMITS = { perTopic: 8, messageCharacters: 900 };

/** Packs blocks into as few messages as fit, never splitting a block. */
function pack(heading: string, blocks: string[], more: number) {
  const messages: string[] = [];
  let current = heading;
  for (const block of blocks) {
    if (current.length + block.length + 2 > LIMITS.messageCharacters && current !== heading) {
      messages.push(current);
      current = block;
    } else current = `${current}\n\n${block}`;
  }
  if (more > 0) current = `${current}\n\n+${more} more. Run the full report on the computer to see them all.`;
  messages.push(current);
  return messages;
}

/** The report as chat messages: plain text, short, links whole. Works for iMessage and WhatsApp. */
export function reportMessages(report: Report, topic: Topic = "all", limit = LIMITS.perTopic) {
  const messages: string[] = [];
  const where = report.regions.length ? ` in ${report.regions.map(regionName).join(", ")}` : "";
  if (topic !== "hiring") {
    messages.push(...(report.funded.length
      ? pack(`Funded in the last ${report.fundedDays} days${where} (${report.funded.length}):`, report.funded.slice(0, limit).map((c, i) => `${i + 1}. ${fundedBlock(c)}`), report.funded.length - limit)
      : [`No funding rounds found in the last ${report.fundedDays} days${where}.`]));
  }
  if (topic !== "funded") {
    const hours = report.leadHours;
    const window = hours <= 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
    messages.push(...(report.leads.length
      ? pack(`Hiring posts on X, last ${window}${where} (${report.leads.length}):`, report.leads.slice(0, limit).map(leadBlock), report.leads.length - limit)
      : [`No fresh hiring posts found${where}.`]));
  }
  return messages;
}

/** The full report as one text, for the terminal and for a file. */
export function reportText(report: Report) {
  return [
    `Scout report, ${report.generatedAt.slice(0, 10)}${report.regions.length ? ` — ${report.regions.map(regionName).join(", ")}` : ""}`,
    "",
    `== WHO GOT FUNDED (last ${report.fundedDays} days): ${report.funded.length} ==`,
    ...report.funded.map((c, i) => `\n${i + 1}. ${fundedBlock(c)}`),
    "",
    `== WHO IS HIRING ON X (last ${report.leadHours} hours): ${report.leads.length} ==`,
    ...report.leads.map((l, i) => `\n${i + 1}. ${leadBlock(l)}\n"${l.text.slice(0, 200)}${l.text.length > 200 ? "…" : ""}"`),
    "",
    "Nothing here was sent to anyone.",
  ].join("\n");
}
