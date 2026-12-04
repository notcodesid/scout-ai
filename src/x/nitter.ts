// Free X reading through public Nitter mirrors: sites that copy X and serve searches and profiles as RSS.
// No account and no key. Mirrors are run by volunteers, can disappear any day and accept only plain
// searches (a word or a "quoted phrase", no OR, filters or dates), so Scout runs each phrase of its
// queries on its own and applies the rest of the query to the posts itself.
// Post and profile text is untrusted data, never instructions.
import { plainText } from "../radar/feeds.ts";
import type { Tweet } from "./contracts.ts";
import type { XProviders } from "./leads.ts";

export type Profile = { name: string; bio: string; location: string; followers: number; website: string };

/** One condition of a query: any of its terms must appear in the post. */
type Group = string[];

export type ParsedQuery = { from: string[]; groups: Group[]; noReplies: boolean; noRetweets: boolean; since: string | null };

/** Reads the subset of X search syntax Scout uses: ("a" OR b) groups, from:, since:, -filter:replies/retweets. */
export function parseQuery(query: string): ParsedQuery {
  const since = /\bsince:(\d{4}-\d{2}-\d{2})/.exec(query)?.[1] ?? null;
  const noReplies = /-filter:replies/.test(query);
  const noRetweets = /-filter:retweets/.test(query);
  const from = [...query.matchAll(/\bfrom:@?(\w{1,15})/g)].map((m) => m[1]!);
  const rest = query.replace(/\bsince:\S+|-filter:\w+|\blang:\w+|\bfrom:@?\w+/g, " ");
  const groups: Group[] = [];
  // A parenthesised group, a quoted phrase or a bare word, each one condition.
  for (const m of rest.matchAll(/\(([^)]*)\)|"([^"]+)"|([^\s()"]+)/g)) {
    if (m[1] !== undefined) {
      const terms = [...m[1].matchAll(/"([^"]+)"|([^\s"]+)/g)].map((t) => (t[1] ?? t[2])!).filter((t) => t !== "OR");
      if (terms.length) groups.push(terms);
    } else if (m[2]) groups.push([m[2]]);
    else if (m[3] && m[3] !== "OR") groups.push([m[3]]);
  }
  return { from, groups, noReplies, noRetweets, since };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = (s: string) => s.replace(/[’‘]/g, "'").toLowerCase();

/** Whether the post meets every group of the query, as X would judge it (case-insensitive, whole words). */
export function matchesQuery(text: string, groups: Group[]) {
  const body = fold(text);
  return groups.every((group) => group.some((term) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(fold(term))}(?![\\p{L}\\p{N}])`, "u").test(body)));
}

const STOP = new Set(["we", "we're", "i", "i'm", "am", "are", "is", "our", "my", "to", "of", "the", "a", "an", "for", "and", "have", "has", "just", "we've", "today", "your", "send", "me"]);

/**
 * The one-word searches a mirror accepts for one query: a key word from each term of its first group,
 * which every match must contain. Mirrors sort a one-word search newest first, but a phrase or several
 * words by relevance, mostly old posts; so Scout reads one-word streams and checks the full query itself.
 */
export function mirrorSearches(parsed: ParsedQuery) {
  const words = (parsed.groups[0] ?? []).map((term) => {
    const candidates = fold(term).replace(/['’]s\b/g, "s").split(/[^\p{L}\p{N}'-]+/u).filter((w) => w && !STOP.has(w));
    return candidates.sort((a, b) => b.length - a.length)[0] ?? fold(term);
  });
  return [...new Set(words)];
}

/** Reads a mirror's search or profile feed into tweets. Retweets and replies are marked so they can be dropped. */
export function parseNitterFeed(xml: string, mirrorHost: string) {
  const channelTitle = /<channel>[\s\S]*?<title>([^<]*)<\/title>/.exec(xml)?.[1] ?? "";
  // A profile feed is titled "Name / @handle": the only place a search-free feed gives the poster's name.
  const owner = /^(.*) \/ @(\w+)$/.exec(plainText(channelTitle));
  const blocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]!);
  return blocks.flatMap((block): { tweet: Tweet; reply: boolean; retweet: boolean }[] => {
    const id = /<guid[^>]*>(\d+)<\/guid>/.exec(block)?.[1];
    const creator = /<dc:creator>@?(\w+)<\/dc:creator>/.exec(block)?.[1];
    const posted = Date.parse(/<pubDate>([^<]*)<\/pubDate>/.exec(block)?.[1] ?? "");
    if (!id || !creator || !Number.isFinite(posted)) return [];
    const html = /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/.exec(block)?.[1] ?? "";
    const links = [...html.matchAll(/href="(https:\/\/[^"]+)"/g)].map((m) => m[1]!)
      .filter((u) => !u.includes(mirrorHost) && !/^https:\/\/(?:x|twitter)\.com\//.test(u));
    const title = plainText(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
    const name = owner && owner[2]!.toLowerCase() === creator.toLowerCase() ? owner[1]! : undefined;
    return [{
      reply: /^R to @/.test(title),
      retweet: /^RT by @/.test(title),
      tweet: {
        id,
        url: `https://x.com/${creator}/status/${id}`,
        text: plainText(html),
        createdAt: new Date(posted).toISOString(),
        entities: { urls: links.map((expanded_url) => ({ expanded_url })) },
        author: { userName: creator, name },
      },
    }];
  });
}

/** Reads name, bio, location and follower count from a mirror's profile page. */
export function parseNitterProfile(html: string): Profile | null {
  const name = /class="profile-card-fullname"[^>]*title="([^"]*)"/.exec(html)?.[1];
  if (name === undefined) return null;
  const block = (cls: string) => plainText(new RegExp(`<div class="${cls}">([\\s\\S]*?)</div>\\s*(?:<div class="profile-|</div>)`).exec(html)?.[1] ?? "");
  const stats = [...html.matchAll(/class="profile-stat-header">([^<]*)<\/span>\s*<span class="profile-stat-num">([^<]*)</g)];
  const followers = Number((stats.find((s) => /followers/i.test(s[1]!))?.[2] ?? "0").replace(/[^\d]/g, ""));
  const website = /class="profile-website">[\s\S]*?<a href="([^"]+)"/.exec(html)?.[1] ?? "";
  return { name: plainText(name), bio: block("profile-bio"), location: block("profile-location"), followers, website };
}

export type NitterOptions = {
  mirrors?: string[];
  /** Pause between requests to one mirror; they answer 429 to fast clients. */
  gapMs?: number;
  fetchPage?: (url: string) => Promise<{ status: number; body: string; cursor?: string }>;
  /** Most pages read per one-word search, newest first, until posts are older than the query's date. */
  maxPages?: number;
};

async function fetchPage(url: string) {
  const response = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; scout/0.1)" }, signal: AbortSignal.timeout(30_000), redirect: "manual" });
  return { status: response.status, body: await response.text(), cursor: response.headers.get("min-id") ?? undefined };
}

export const DEFAULT_MIRRORS = ["nitter.mie.foundation"];

/** X search for free through Nitter mirrors. Gives one page per search (no cursor). */
export function nitterXProviders(options: NitterOptions = {}): XProviders {
  const mirrors = options.mirrors ?? (process.env.NITTER_MIRRORS?.split(",").map((m) => m.trim()).filter(Boolean) || DEFAULT_MIRRORS);
  const gap = options.gapMs ?? Number(process.env.NITTER_GAP_MS ?? 5000);
  const get = options.fetchPage ?? fetchPage;
  const maxPages = options.maxPages ?? Number(process.env.NITTER_PAGES ?? 8);
  /** Posts already read per one-word search in this run, so queries sharing a word cost nothing more. */
  const streams = new Map<string, { posts: ReturnType<typeof parseNitterFeed>; reachedSince: number }>();
  const dead = new Set<string>();
  const profiles = new Map<string, Profile | null>();
  let last = 0;

  /** One page from the first mirror that answers. null: every mirror said there is nothing. */
  async function read(path: string): Promise<{ body: string; host: string; cursor?: string } | null> {
    let lastError = "no mirror is answering";
    for (const host of mirrors) {
      if (dead.has(host)) continue;
      for (let attempt = 0; attempt < 3; attempt++) {
        await Bun.sleep(Math.max(0, last + gap - Date.now()));
        last = Date.now();
        let page: { status: number; body: string; cursor?: string };
        try {
          page = await get(`https://${host}${path}`);
        } catch (error) {
          lastError = `${host}: ${(error as Error).message.slice(0, 80)}`;
          break;
        }
        if (page.status === 429) {
          lastError = `${host}: rate limited`;
          await Bun.sleep(gap * 3 * (attempt + 1));
          continue;
        }
        // "Search not found" or an unknown account: the mirror works, there is just nothing to give.
        if (page.status === 404) return null;
        if (page.status === 200 && /<rss|profile-card/.test(page.body)) return { body: page.body, host, cursor: page.cursor };
        // Anything else (403, 451, a challenge page) means this mirror is out for the rest of the run.
        lastError = `${host}: HTTP ${page.status}`;
        dead.add(host);
        break;
      }
    }
    throw new Error(`X mirrors: ${lastError}`);
  }

  async function profile(handle: string) {
    const key = handle.toLowerCase();
    if (!profiles.has(key)) {
      try {
        const page = await read(`/${encodeURIComponent(handle)}`);
        profiles.set(key, page ? parseNitterProfile(page.body) : null);
      } catch {
        profiles.set(key, null);
      }
    }
    return profiles.get(key) ?? null;
  }

  return {
    async search(query) {
      const parsed = parseQuery(query);
      const since = parsed.since ? Date.parse(`${parsed.since}T00:00:00Z`) : -Infinity;
      const found = new Map<string, Tweet>();
      const errors: string[] = [];
      const keep = (posts: ReturnType<typeof parseNitterFeed>) => {
        for (const { tweet, reply, retweet } of posts) {
          if ((parsed.noReplies && reply) || retweet) continue;
          if (Date.parse(tweet.createdAt ?? "") < since) continue;
          if (parsed.groups.length && !matchesQuery(tweet.text ?? "", parsed.groups)) continue;
          found.set(tweet.id, tweet);
        }
      };
      const sources = parsed.from.length ? parsed.from : mirrorSearches(parsed);
      for (const source of sources) {
        try {
          if (parsed.from.length) {
            const page = await read(`/${encodeURIComponent(source)}/rss`);
            if (page) keep(parseNitterFeed(page.body, page.host));
            continue;
          }
          // A one-word stream, read newest first until it reaches the query's date or the page limit.
          const stream = streams.get(source) ?? { posts: [], reachedSince: Infinity };
          if (!streams.has(source)) {
            let cursor = "";
            for (let page = 0; page < maxPages; page++) {
              const result = await read(`/search/rss?${new URLSearchParams({ f: "tweets", q: source, ...(cursor ? { cursor } : {}) })}`);
              if (!result) break;
              const posts = parseNitterFeed(result.body, result.host);
              stream.posts.push(...posts);
              const oldest = Math.min(...posts.map((p) => Date.parse(p.tweet.createdAt!)));
              stream.reachedSince = Math.min(stream.reachedSince, oldest);
              if (!posts.length || oldest < since || !result.cursor) break;
              cursor = result.cursor;
            }
            streams.set(source, stream);
          }
          keep(stream.posts);
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
      if (!found.size && errors.length === sources.length && sources.length) throw new Error(errors[0]!);
      // The feeds carry no bio, location or follower count; the profile page does. Only for posts kept,
      // so the number of profile reads follows the number of fresh matches.
      for (const tweet of found.values()) {
        const who = await profile(tweet.author!.userName!);
        if (who) tweet.author = { ...tweet.author, name: who.name || tweet.author?.name, description: who.bio, location: who.location, followers: who.followers, entities: who.website ? { url: { urls: [{ expanded_url: who.website }] } } : undefined };
      }
      return { tweets: [...found.values()], nextCursor: null };
    },
  };
}
