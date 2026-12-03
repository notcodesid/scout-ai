// What Scout tells the user: who got funded, and who is hiring. Built only from what the two
// agents stored, so it is safe to build from the message loop: no network, no model.
import { refresh, type HiringStore } from "../hiring/check.ts";
import type { HiringCheck, Post } from "../hiring/contracts.ts";
import type { FundedCompany } from "../radar/contracts.ts";
import type { RadarStore } from "../radar/radar.ts";
import { rankLeads, type XLeadStore } from "../x/leads.ts";
import type { Lead } from "../x/contracts.ts";

export type Funded = FundedCompany & { firstSeen: string };
/** A funded company with a recent hiring post found on LinkedIn or X by the hiring check. */
export type FundedHiring = { company: Funded; check: HiringCheck; post: Post };

export type Report = {
  generatedAt: string;
  fundedDays: number;
  leadHours: number;
  /** Rounds announced inside the window, newest first. */
  funded: Funded[];
  /** Fresh hiring posts found on X, funded companies and founders first. */
  leads: Lead[];
  fundedHiring: FundedHiring[];
};

export type ReportOptions = { now?: Date; fundedDays?: number; leadHours?: number; postDays?: number };

const when = (c: Funded) => Date.parse(c.announcedOn ?? "") || Date.parse(c.publishedDate ?? "") || Date.parse(c.firstSeen);

export function buildReport(stores: { radar: RadarStore; hiring: HiringStore; leads: XLeadStore }, options: ReportOptions = {}): Report {
  const now = options.now ?? new Date();
  const fundedDays = options.fundedDays ?? 30;
  const leadHours = options.leadHours ?? 72;
  const postDays = options.postDays ?? 14;
  const all = stores.radar.all() as Funded[];
  const funded = all.filter((c) => now.getTime() - when(c) <= fundedDays * 86_400_000).sort((a, b) => when(b) - when(a));
  // Stored leads carry the age they had when found; it is recomputed against now.
  const leads = rankLeads(
    stores.leads.all()
      .map((lead) => ({ ...lead, hoursOld: Math.round(((now.getTime() - Date.parse(lead.postedAt)) / 3_600_000) * 10) / 10 }))
      .filter((lead) => lead.hoursOld <= leadHours),
  );
  const byKey = new Map(all.map((c) => [c.key, c]));
  const fundedHiring = stores.hiring.all()
    .map((check) => refresh(check, now))
    .flatMap((check): FundedHiring[] => {
      const company = byKey.get(check.key);
      const post = check.posts.find((p) => p.primary !== false && p.publishedDate && now.getTime() - Date.parse(p.publishedDate) <= postDays * 86_400_000);
      return company && post ? [{ company, check, post }] : [];
    })
    .sort((a, b) => Date.parse(b.post.publishedDate!) - Date.parse(a.post.publishedDate!));
  return { generatedAt: now.toISOString(), fundedDays, leadHours, funded, leads, fundedHiring };
}

const day = (iso: string | null | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
const stage = (s: string) => (s === "unknown" ? "stage not stated" : s);
const age = (hours: number) => (hours < 48 ? `${Math.max(1, Math.round(hours))}h ago` : `${Math.round(hours / 24)} days ago`);

/** One funded company, as a short block of plain text. */
export function fundedBlock(c: Funded) {
  return [
    `${c.company} — ${stage(c.stage)}${c.amount ? `, ${c.amount}` : ""}${c.city ? `, ${c.city}` : ""}`,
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
    lead.funded ? `Funded: ${lead.funded.amount ?? "undisclosed"} (${stage(lead.funded.stage)})` : "",
    apply ? `Apply: ${apply}` : "",
    lead.url,
  ].filter(Boolean).join("\n");
}

export function fundedHiringBlock({ company, post }: FundedHiring) {
  const likes = post.reactions == null ? "" : ` · ${post.reactions} reactions`;
  return [
    `${post.role ?? "Hiring"} at ${company.company} — ${stage(company.stage)}${company.amount ? `, ${company.amount}` : ""}`,
    `${post.author ?? "Company post"}${post.byFounder ? " (founder)" : ""} · ${day(post.publishedDate)}${likes}`,
    post.url,
  ].join("\n");
}

export type Topic = "funded" | "hiring" | "all";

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
  if (topic !== "hiring") {
    messages.push(...(report.funded.length
      ? pack(`Funded in the last ${report.fundedDays} days (${report.funded.length}):`, report.funded.slice(0, limit).map(fundedBlock), report.funded.length - limit)
      : [`No funding rounds found in the last ${report.fundedDays} days.`]));
  }
  if (topic !== "funded") {
    const hours = report.leadHours;
    const window = hours <= 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
    if (report.leads.length) messages.push(...pack(`Hiring posts on X, last ${window} (${report.leads.length}):`, report.leads.slice(0, limit).map(leadBlock), report.leads.length - limit));
    if (report.fundedHiring.length) messages.push(...pack(`Funded companies hiring (${report.fundedHiring.length}):`, report.fundedHiring.slice(0, limit).map(fundedHiringBlock), report.fundedHiring.length - limit));
    if (!report.leads.length && !report.fundedHiring.length) messages.push("No fresh hiring posts found.");
  }
  return messages;
}

/** The full report as one text, for the terminal and for a file. */
export function reportText(report: Report) {
  return [
    `Scout report, ${report.generatedAt.slice(0, 10)}`,
    "",
    `== WHO GOT FUNDED (last ${report.fundedDays} days): ${report.funded.length} ==`,
    ...report.funded.map((c, i) => `\n${i + 1}. ${fundedBlock(c)}`),
    "",
    `== WHO IS HIRING ON X (last ${report.leadHours} hours): ${report.leads.length} ==`,
    ...report.leads.map((l, i) => `\n${i + 1}. ${leadBlock(l)}\n"${l.text.slice(0, 200)}${l.text.length > 200 ? "…" : ""}"`),
    "",
    `== FUNDED COMPANIES WITH A RECENT HIRING POST: ${report.fundedHiring.length} ==`,
    ...report.fundedHiring.map((h, i) => `\n${i + 1}. ${fundedHiringBlock(h)}`),
    "",
    "Nothing here was sent to anyone.",
  ].join("\n");
}
