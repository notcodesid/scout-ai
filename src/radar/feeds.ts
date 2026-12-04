// Funding news straight from the outlets that publish it: their RSS feeds. Free, minutes old, and
// no search service in between. A word filter drops most stories before any model sees them.
import { createHash } from "node:crypto";
import { publicURL } from "../shared.ts";
import type { Article, Region } from "./contracts.ts";

export type Feed = { url: string; region: Region; /** Set when the outlet covers one country. */ country?: string };

/** Outlets whose feeds answered when checked, by the part of the world they cover. */
export const FEEDS: Feed[] = [
  // These two cover startups everywhere, so the story has to say where the company is.
  { url: "https://techcrunch.com/category/startups/feed/", region: "unknown" },
  { url: "https://www.thesaasnews.com/feed", region: "unknown" },
  { url: "https://www.alleywatch.com/feed/", region: "north-america", country: "United States" },
  { url: "https://pulse2.com/feed/", region: "north-america" },
  { url: "https://betakit.com/feed/", region: "north-america", country: "Canada" },
  { url: "https://tech.eu/feed/", region: "europe" },
  { url: "https://sifted.eu/feed", region: "europe" },
  { url: "https://www.eu-startups.com/feed/", region: "europe" },
  { url: "https://siliconcanals.com/feed/", region: "europe" },
  { url: "https://www.siliconrepublic.com/feed", region: "europe", country: "Ireland" },
  { url: "https://www.uktech.news/feed", region: "europe", country: "United Kingdom" },
  { url: "https://entrackr.com/rss", region: "india", country: "India" },
  { url: "https://inc42.com/feed/", region: "india", country: "India" },
  { url: "https://yourstory.com/feed", region: "india", country: "India" },
  { url: "https://www.techinasia.com/feed", region: "asia" },
  { url: "https://techcabal.com/feed/", region: "africa" },
  { url: "https://disrupt-africa.com/feed/", region: "africa" },
  { url: "https://www.wamda.com/feed", region: "middle-east" },
  { url: "https://latamlist.com/feed/", region: "latin-america" },
  { url: "https://contxto.com/en/feed/", region: "latin-america" },
  { url: "https://www.smartcompany.com.au/startupsmart/feed/", region: "oceania" },
];

export type FeedItem = { url: string; title: string; publishedDate: string | null; text: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", euro: "€", pound: "£" };
const decode = (value: string) =>
  value.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);

/** Page or feed markup as plain text. */
export function plainText(html: string) {
  return decode(decode(
    html.replace(/<!\[CDATA\[|\]\]>/g, "")
      .replace(/<(script|style|noscript|svg|nav|footer|header|form|aside)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|br)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )).replace(/[ \t\r]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

const tag = (xml: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml)?.[1] ?? "";

/** Reads an RSS or Atom feed. Items without a usable link or title are left out. */
export function parseFeed(xml: string): FeedItem[] {
  const blocks = [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]!);
  return blocks.flatMap((block): FeedItem[] => {
    const link = plainText(tag(block, "link")) || /<link[^>]+href=["']([^"']+)["']/i.exec(block)?.[1] || "";
    const title = plainText(tag(block, "title"));
    const date = Date.parse(plainText(tag(block, "pubDate") || tag(block, "published") || tag(block, "updated") || tag(block, "dc:date")));
    let url: string;
    try {
      url = publicURL(link.trim());
    } catch {
      return [];
    }
    if (!title) return [];
    // The fullest text the feed carries: the whole article when the outlet includes it, else the summary.
    const body = [tag(block, "content:encoded"), tag(block, "content"), tag(block, "description"), tag(block, "summary")].map(plainText).sort((a, b) => b.length - a.length)[0] ?? "";
    return [{ url, title, publishedDate: Number.isFinite(date) ? new Date(date).toISOString() : null, text: body }];
  });
}

const RAISE = /\b(?:rais(?:es|ed|ing)|secur(?:es|ed)|bags?|bagged|lands?|landed|closes?|closed|nets?|netted|banks?|banked|scoops?|snags?|picks? up|gets?|pulls? in|receives?|announces?)\b/i;
const MONEY = /[$€£₹]\s?\d|\b\d+(?:\.\d+)?\s?(?:m|mn|million|k|crore|cr)\b|\b(?:usd|eur|gbp|inr|rs\.?)\s?\d/i;
const ROUND = /\b(?:pre-?seed|seed|series [a-c]|pre-series [a-c]|funding|round|investment|backing|financing|venture)\b/i;
const NOT_A_ROUND = /\b(?:ipo|acquires?|acquired|acquisition|merger|layoffs?|lays? off|lawsuit|sues?|shuts? down|fund [ivx]+\b|new fund|closes? (?:its |a )?(?:\w+ )?fund|debt facility|valuation report|quarterly|q[1-4] (?:revenue|results))\b/i;

/**
 * Whether a headline (with its summary) reads like a startup announcing a round, or a roundup of several.
 * Cheap on purpose: it decides which stories are worth a model call, and the model and the quote check
 * decide what is kept.
 */
export function looksLikeFunding(title: string, summary = "") {
  if (/funding (?:roundup|report|galore|wrap|digest)|startups? (?:that )?raised|raised (?:over |about )?[$₹€£]?\s?[\d.]+\s?\w* this week|weekly funding/i.test(title)) return true;
  if (NOT_A_ROUND.test(title)) return false;
  const text = `${title} ${summary.slice(0, 400)}`;
  // A raise verb in the headline, with a sum of money or a round named somewhere near it.
  return RAISE.test(title) && (MONEY.test(text) || ROUND.test(text));
}

export type Fetch = (url: string) => Promise<string>;

export type FeedRun = { articles: Article[]; feeds: number; feedsFailed: string[]; items: number; matched: number };

/**
 * Reads every feed and returns the funding stories published since `since`, with their text.
 * A story whose feed carries only a summary is fetched from the outlet; if that fails the summary is used.
 */
export async function readFeeds(fetchText: Fetch, since: Date, feeds = FEEDS, minCharacters = 600): Promise<FeedRun> {
  const run: FeedRun = { articles: [], feeds: feeds.length, feedsFailed: [], items: 0, matched: 0 };
  const seen = new Set<string>();
  const perFeed = await Promise.all(feeds.map(async (feed) => {
    try {
      return { feed, items: parseFeed(await fetchText(feed.url)) };
    } catch (error) {
      run.feedsFailed.push(`${new URL(feed.url).hostname}: ${(error as Error).message.slice(0, 60)}`);
      return { feed, items: [] as FeedItem[] };
    }
  }));
  for (const { feed, items } of perFeed) {
    run.items += items.length;
    for (const item of items) {
      if (seen.has(item.url) || (item.publishedDate && Date.parse(item.publishedDate) < since.getTime())) continue;
      if (!looksLikeFunding(item.title, item.text)) continue;
      seen.add(item.url);
      run.matched++;
      let text = item.text;
      if (text.length < minCharacters) text = await fetchText(item.url).then(articleText, () => text).then((page) => (page.length > text.length ? page : text));
      run.articles.push({
        id: `a-${createHash("sha256").update(item.url).digest("hex").slice(0, 10)}`,
        url: item.url, title: item.title, publishedDate: item.publishedDate, text: `${item.title}\n${text}`, region: feed.region, country: feed.country ?? null,
      });
    }
  }
  return run;
}

/** The story out of an article page: the <article> or <main> element when there is one. */
export function articleText(html: string) {
  const main = /<article\b[\s\S]*?<\/article>/i.exec(html)?.[0] ?? /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? html;
  return plainText(main);
}

export const fetchText: Fetch = async (url) => {
  const response = await fetch(url, {
    redirect: "follow", signal: AbortSignal.timeout(20_000),
    headers: { "user-agent": "Mozilla/5.0 (compatible; ScoutBot/1.0)", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
};
