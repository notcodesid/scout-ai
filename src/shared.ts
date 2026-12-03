// Small helpers shared by the funding and hiring agents.
import { isIP } from "node:net";
import removeMarkdown from "remove-markdown";

/** Only public https pages are ever fetched or shown: no credentials, ports, IPs or internal names. */
export function publicURL(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    isIP(host.replace(/^\[|\]$/g, "")) ||
    !host.includes(".") ||
    ["localhost", "local", "internal", "test", "invalid"].some((s) => host === s || host.endsWith(`.${s}`))
  ) {
    throw new Error("Use a public HTTPS URL.");
  }
  url.hash = "";
  return url.href;
}

/** Reads a model's JSON answer, with or without a Markdown fence. */
export function parseJSON(text: string) {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  const body = (fence ? fence[1]! : trimmed).trim();
  try {
    return JSON.parse(body);
  } catch (error) {
    // Some models emit JavaScript-style escaped apostrophes inside otherwise valid JSON.
    const repaired = body.replace(/\\'/g, "'");
    if (repaired !== body) return JSON.parse(repaired);
    throw error;
  }
}

/** Normalises text so a quote can be checked against the page it claims to come from. */
export function comparableQuote(value: string) {
  return removeMarkdown(value)
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}
