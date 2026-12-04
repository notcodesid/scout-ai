// Finds a company's website without a search service: try the domains a company of that name
// would use, and accept one only when the page itself carries the company's name.
import { coreKey, isAmbiguousName, nameRegex } from "./names.ts";

/** Reads a page's title (and site name). Resolves null when the page does not load. */
export type ReadTitle = (url: string) => Promise<string | null>;

const ENDINGS = ["com", "ai", "io", "co", "in", "app", "dev", "so", "xyz", "tech"];

/** Likely home pages for a company name, most likely first. "Karta AI" → karta.ai, karta.com, getkarta.com, ... */
export function candidateSites(company: string) {
  const core = coreKey(company);
  if (core.length < 3) return [];
  const stated = /\.([a-z]{2,5})$/i.exec(company.trim())?.[1]?.toLowerCase();
  const suffix = /\bai$/i.test(company.trim()) ? "ai" : null;
  const endings = [...new Set([stated, suffix, ...ENDINGS].filter((e): e is string => !!e))];
  // "PowerUp Money" → powerup.money: some names are the domain, with the last word as its ending.
  const words = company.trim().toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  const spelled = words.length >= 2 && /^[a-z]{2,10}$/.test(words.at(-1)!) ? [`${words.slice(0, -1).join("")}.${words.at(-1)}`] : [];
  const hosts = [...spelled, ...endings.map((e) => `${core}.${e}`), `get${core}.com`, `try${core}.com`, `${core}hq.com`, `use${core}.com`, `${core}app.com`];
  return [...new Set(hosts)].map((host) => `https://${host}/`);
}

const GENERIC_WORDS = new Set(["platform", "company", "startup", "solutions", "services", "building", "provides", "offers", "based", "business", "businesses", "technology", "powered", "india", "indian", "global"]);
const stem = (word: string) => word.replace(/(?:ing|ers?|ies|es|s)$/, "");

/**
 * The first candidate whose page names the company and describes the same kind of business.
 * Another company can share the name ("BioStack"), so the page must also share a distinctive word
 * with what this company does. When nothing is known about the company, only an unusual name is trusted.
 */
export async function findWebsite(target: { company: string; whatItDoes?: string | null }, read: ReadTitle, limit = 10) {
  const named = nameRegex(target.company);
  const hints = [...new Set((target.whatItDoes ?? "").toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 5 && !GENERIC_WORDS.has(word)).map(stem))];
  for (const url of candidateSites(target.company).slice(0, limit)) {
    const page = (await read(url).catch(() => null))?.toLowerCase();
    if (!page || !named.test(page)) continue;
    // The company's own name must not count as a description word ("Glazeworks" is not proof of glazes).
    const rest = page.replace(new RegExp(named.source, "gi"), " ").replace(new RegExp(coreKey(target.company), "g"), " ");
    if (hints.length ? !hints.some((word) => rest.includes(word)) : isAmbiguousName(target.company)) continue;
    return url;
  }
  return null;
}

/** Fetches a page and returns its title, site name and description as one line of text. */
export const readTitle: ReadTitle = async (url) => {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 (compatible; ScoutBot/1.0)", accept: "text/html" } });
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes("html")) return null;
  // The page must still be the candidate's own site, not a parked-domain or marketplace redirect.
  if (new URL(response.url).hostname.replace(/^www\./, "") !== new URL(url).hostname) return null;
  const html = (await response.text()).slice(0, 60_000);
  const pick = (pattern: RegExp) => pattern.exec(html)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  const text = [
    pick(/<title[^>]*>([^<]{1,200})<\/title>/i),
    pick(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{1,120})["']/i),
    pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i),
  ].filter(Boolean).join(" | ");
  return text || null;
};
