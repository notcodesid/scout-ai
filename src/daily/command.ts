// The chat side: which texts ask for what, and what to send back. Pure and Spectrum-free so it
// can be tested. It only reads what the daily run stored; it never searches or contacts anyone.
import { reportMessages, type Report, type Topic } from "./report.ts";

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

/** Which report the message asks for, or null when it is not a command. */
export const topicOf = (text: string): Topic | null => parseAsk(text)?.topic ?? null;

/** The messages to send back for any inbound text. `load` builds the stored report for the regions asked for; a throw means it could not be read. */
export function reply(text: string, load: (ask: Ask) => Report): string[] {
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
