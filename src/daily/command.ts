// The chat side: which texts ask for what, and what to send back. Pure and Spectrum-free so it
// can be tested. It only reads what the daily run stored; it never searches or contacts anyone.
import { reportMessages, type Funded, type Report, type Topic } from "./report.ts";
import { contactText, type Contacts } from "../contact.ts";
import { companyKey } from "../radar/contracts.ts";

import type { Region } from "../radar/contracts.ts";

const TOPICS: [Topic, RegExp][] = [
  ["funded", /^(?:funded|funding|who got funded|who raised|radar|raises?)\b/],
  ["hiring", /^(?:hiring|jobs|who'?s hiring|who is hiring|leads)\b/],
  ["all", /^(?:all|digest|today|update|both|everything)\b/],
];
// How people name a part of the world, mapped to Scout's regions.
const PLACES: [Region, RegExp][] = [
  ["north-america", /\b(?:us|usa|u\.s\.|america|united states|states|north america|canada|sf|nyc)\b/],
  ["europe", /\b(?:europe|eu|uk|britain|london|germany|france)\b/],
  ["india", /\b(?:india|bangalore|bengaluru|blr|mumbai|delhi)\b/],
  ["asia", /\b(?:asia|sea|southeast asia|singapore|japan)\b/],
  ["middle-east", /\b(?:middle east|mena|uae|dubai|gulf|israel)\b/],
  ["africa", /\b(?:africa|nigeria|kenya)\b/],
  ["latin-america", /\b(?:latam|latin america|south america|brazil|mexico)\b/],
  ["oceania", /\b(?:australia|anz|oceania|new zealand|sydney)\b/],
];

export const HELP = [
  "I'm Scout. I track two things:",
  "• funded — startups that just raised",
  "• hiring — fresh \"we're hiring\" posts from founders",
  "Text one of those words, or \"all\" for both.",
  "Add a place to narrow it: \"funded europe\", \"hiring india\", \"hiring us remote\".",
  "Text \"contact 3\" (or \"contact Pangram\") for how to reach a company from the funded list.",
].join("\n");

export const NOTHING_YET = "Nothing collected yet. The daily run (bun run daily) fills this in.";

export type Ask = { topic: Topic; regions: Region[]; remote: boolean };

/** What the message asks for, or null when it is not a command. The first word picks the topic; places narrow it. */
export function parseAsk(text: string): Ask | null {
  const said = text.trim().toLowerCase().replace(/[’‘`]/g, "'").replace(/[\s?.!]+$/, "").replace(/\s+/g, " ");
  const topic = TOPICS.find(([, pattern]) => pattern.test(said));
  if (!topic) return null;
  const rest = said.replace(topic[1], "").replace(/\b(?:in|for|from|the|and|or|only|please|startups?|posts?|jobs?|roles?)\b/g, " ").trim();
  const regions = PLACES.filter(([, pattern]) => pattern.test(rest)).map(([region]) => region);
  const remote = /\bremote\b/.test(rest);
  // Words after the topic that name neither a place nor "remote" mean this was a sentence, not a command.
  const leftover = PLACES.reduce((left, [, pattern]) => left.replace(new RegExp(pattern.source, "g"), " "), rest).replace(/\bremote\b|,/g, " ").trim();
  return leftover ? null : { topic: topic[0], regions, remote };
}

export type ContactAsk = { pick: number | null; name: string | null; regions: Region[] };

/** "contact 3", "contact 2 europe", "email Pangram": a company from the funded list, by its number or name. */
export function parseContact(text: string): ContactAsk | null {
  const said = text.trim().toLowerCase().replace(/[’‘`]/g, "'").replace(/[\s?.!]+$/, "").replace(/\s+/g, " ");
  const m = /^(?:contact|email|mail|reach|founders?)\s+(?:for\s+|of\s+)?(.+)$/.exec(said);
  if (!m) return null;
  const number = /^#?(\d{1,3})\b(.*)$/.exec(m[1]!);
  if (number) {
    const regions = PLACES.filter(([, pattern]) => pattern.test(number[2]!)).map(([region]) => region);
    return { pick: Number(number[1]), name: null, regions };
  }
  return { pick: null, name: m[1]!.trim(), regions: [] };
}

/** The funded company a contact request means, from the report it was listed in. */
export function pickCompany(ask: ContactAsk, report: Report): Funded | null {
  if (ask.pick !== null) return report.funded[ask.pick - 1] ?? null;
  const wanted = companyKey(ask.name ?? "");
  if (!wanted) return null;
  return report.funded.find((c) => companyKey(c.company) === wanted) ?? report.funded.find((c) => companyKey(c.company).startsWith(wanted) || wanted.startsWith(companyKey(c.company))) ?? null;
}

/** Which report the message asks for, or null when it is not a command. */
export const topicOf = (text: string): Topic | null => parseAsk(text)?.topic ?? null;

/** The messages to send back for any inbound text. `load` builds the stored report for the regions asked for; a throw means it could not be read. */
export function reply(text: string, load: (ask: Ask) => Report, contactsOf: (company: Funded) => Contacts | null = () => null): string[] {
  const wantsContact = parseContact(text);
  if (wantsContact) {
    let report: Report;
    try {
      report = load({ topic: "funded", regions: wantsContact.regions, remote: false });
    } catch {
      return ["I couldn't read the stored report. Run bun run daily again."];
    }
    const company = pickCompany(wantsContact, report);
    if (!company) return [wantsContact.pick !== null ? `There is no number ${wantsContact.pick} in the funded list (it has ${report.funded.length}). Text "funded" to see it.` : `I can't find "${wantsContact.name}" in the funded list. Text "funded" to see it.`];
    const found = contactsOf(company);
    return [found ? contactText(found) : `${company.company}${company.website ? ` · ${company.website}` : ""}\n${company.founders?.length ? `Founders: ${company.founders.join(", ")}\n` : ""}Its site hasn't been checked for emails yet; the next daily run will.`];
  }
  const ask = parseAsk(text);
  if (!ask) return [HELP];
  let report: Report;
  try {
    report = load(ask);
  } catch {
    return ["I couldn't read the stored report. Run bun run daily again."];
  }
  if (!report.funded.length && !report.leads.length && !ask.regions.length) return [NOTHING_YET];
  return reportMessages(report, ask.topic);
}
