// The chat side: which texts ask for what, and what to send back. Pure and Spectrum-free so it
// can be tested. It only reads what the daily run stored; it never searches or contacts anyone.
import { reportMessages, type Report, type Topic } from "./report.ts";

const COMMANDS: Record<Topic, string[]> = {
  funded: ["funded", "funding", "who got funded", "who raised", "radar"],
  hiring: ["hiring", "jobs", "who's hiring", "whos hiring", "who is hiring", "leads"],
  all: ["all", "digest", "today", "update", "both"],
};

export const HELP = [
  "I'm Scout. I track two things:",
  "• funded — Indian startups that just raised",
  "• hiring — fresh \"we're hiring\" posts from founders",
  "Text one of those words, or \"all\" for both.",
].join("\n");

export const NOTHING_YET = "Nothing collected yet. The daily run (bun run daily) fills this in.";

/** Which report the message asks for, or null when it is not a command. */
export function topicOf(text: string): Topic | null {
  const said = text.trim().toLowerCase().replace(/[’‘`]/g, "'").replace(/[\s?.!]+$/, "").replace(/\s+/g, " ");
  for (const topic of Object.keys(COMMANDS) as Topic[]) if (COMMANDS[topic].includes(said)) return topic;
  return null;
}

/** The messages to send back for any inbound text. `load` reads the stored report; a throw means it could not be read. */
export function reply(text: string, load: () => Report): string[] {
  const topic = topicOf(text);
  if (!topic) return [HELP];
  let report: Report;
  try {
    report = load();
  } catch {
    return ["I couldn't read the stored report. Run bun run daily again."];
  }
  if (!report.funded.length && !report.leads.length && !report.fundedHiring.length) return [NOTHING_YET];
  return reportMessages(report, topic);
}
