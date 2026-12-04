import { describe, expect, test } from "bun:test";
import { matchesQuery, mirrorSearches, nitterXProviders, parseNitterFeed, parseNitterProfile, parseQuery } from "../src/x/nitter.ts";
import { buildQueries } from "../src/x/contracts.ts";

const item = (id: string, creator: string, title: string, html: string, date: string) => `
      <item>
        <title>${title}</title>
        <dc:creator>@${creator}</dc:creator>
        <description><![CDATA[${html}]]></description>
        <pubDate>${date}</pubDate>
        <guid isPermaLink="false">${id}</guid>
        <link>http://m.example/${creator}/status/${id}#m</link>
      </item>`;

const feed = (title: string, items: string) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${title}</title><link>http://m.example/</link>${items}</channel></rss>`;

const PROFILE = `<div class="profile-card-tabs-name">
  <a class="profile-card-fullname" href="/asha" title="Asha Rao">Asha Rao</a>
  <a class="profile-card-username" href="/asha" title="@asha">@asha</a>
</div>
<div class="profile-card-extra">
  <div class="profile-bio"><p dir="auto">Co-founder &amp; CEO at <a href="/acme">@acme</a>. Building agents.</p></div>
  <div class="profile-location">
    <span><div class="icon-container"><span class="icon-location" title=""></span></div></span>
    <span>Berlin, Germany</span>
  </div>
  <div class="profile-website"><span>
    <div class="icon-container"><span class="icon-link" title=""></span></div>
    <a href="https://acme.dev">acme.dev</a>
  </span></div>
  <div class="profile-joindate">Joined 2020</div>
  <ul class="profile-statlist">
    <li class="followers"><span class="profile-stat-header">Followers</span>
    <span class="profile-stat-num">1,204</span></li>
  </ul>
</div>`;

describe("query translation", () => {
  test("reads groups, handles, dates and filters", () => {
    const q = parseQuery(`("we're hiring" OR "I am hiring") (founding OR seed) -filter:replies -filter:retweets lang:en since:2026-12-01`);
    expect(q.groups).toEqual([["we're hiring", "I am hiring"], ["founding", "seed"]]);
    expect(q.since).toBe("2026-12-01");
    expect(q.noReplies).toBe(true);
    expect(parseQuery(`(from:asha OR from:bob) -filter:retweets since:2026-12-01`).from).toEqual(["asha", "bob"]);
    expect(parseQuery(`"Acme" -filter:retweets`).groups).toEqual([["Acme"]]);
  });

  test("reads one key word per term of the first group and checks the rest locally", () => {
    const q = parseQuery(buildQueries(new Date("2026-12-01"))[0]!);
    expect(mirrorSearches(q)).toEqual(["hiring"]);
    expect(mirrorSearches(parseQuery(`("founding engineer" OR "founder's office" OR "chief of staff") hiring`))).toEqual(["founding", "founders", "chief"]);
    expect(matchesQuery("We’re hiring a founding engineer!", q.groups)).toBe(true);
    expect(matchesQuery("We're hiring at the hospital", q.groups)).toBe(false);
    expect(matchesQuery("Seedling store: we are hiring", [["we are hiring"], ["seed"]])).toBe(false);
  });
});

describe("mirror pages", () => {
  test("reads a feed, marking replies and retweets", () => {
    const xml = feed("Asha Rao / @asha",
      item("1", "asha", "We are hiring", `<p>We are hiring a founding engineer. <a href="https://acme.dev/jobs">acme.dev/jobs</a> <a href="http://m.example/bob">@bob</a></p>`, "Thu, 03 Dec 2026 09:00:00 GMT")
      + item("2", "bob", "R to @asha: congrats", "<p>congrats</p>", "Thu, 03 Dec 2026 10:00:00 GMT")
      + item("3", "carol", "RT by @asha: hi", "<p>hi</p>", "Thu, 03 Dec 2026 11:00:00 GMT"));
    const posts = parseNitterFeed(xml, "m.example");
    expect(posts.map((p) => [p.tweet.id, p.reply, p.retweet])).toEqual([["1", false, false], ["2", true, false], ["3", false, true]]);
    expect(posts[0]!.tweet.url).toBe("https://x.com/asha/status/1");
    expect(posts[0]!.tweet.author).toEqual({ userName: "asha", name: "Asha Rao" });
    expect(posts[0]!.tweet.entities?.urls).toEqual([{ expanded_url: "https://acme.dev/jobs" }]);
    expect(posts[0]!.tweet.createdAt).toBe("2026-12-03T09:00:00.000Z");
  });

  test("reads a profile page", () => {
    expect(parseNitterProfile(PROFILE)).toEqual({ name: "Asha Rao", bio: "Co-founder & CEO at @acme . Building agents.", location: "Berlin, Germany", followers: 1204, website: "https://acme.dev" });
    expect(parseNitterProfile("<html>error</html>")).toBeNull();
  });
});

describe("provider", () => {
  const pages = (routes: Record<string, { status: number; body: string }>, seen: string[] = []) =>
    async (url: string) => {
      seen.push(url);
      const path = url.replace(/^https:\/\/[^/]+/, "");
      return routes[path] ?? { status: 404, body: "Search not found" };
    };

  test("keeps fresh matching posts and fills in the poster's profile", async () => {
    const search = feed("Search", item("10", "asha", "x", "<p>We are hiring a founding engineer</p>", "Thu, 03 Dec 2026 09:00:00 GMT")
      + item("11", "old", "x", "<p>We are hiring a founding engineer</p>", "Thu, 03 Dec 2025 09:00:00 GMT")
      + item("12", "dan", "x", "<p>We are hiring nurses</p>", "Thu, 03 Dec 2026 09:00:00 GMT"));
    const seen: string[] = [];
    const x = nitterXProviders({
      mirrors: ["m.example"], gapMs: 0,
      fetchPage: pages({ [`/search/rss?f=tweets&q=hiring`]: { status: 200, body: search }, "/asha": { status: 200, body: PROFILE } }, seen),
    });
    const result = await x.search(`("we are hiring" OR "we're hiring") (founding OR seed) -filter:replies since:2026-12-01`, "");
    expect(result.tweets.map((t) => t.id)).toEqual(["10"]);
    expect(result.tweets[0]!.author).toMatchObject({ userName: "asha", description: "Co-founder & CEO at @acme . Building agents.", location: "Berlin, Germany", followers: 1204 });
    expect(result.nextCursor).toBeNull();
    expect(seen.filter((u) => u.endsWith("/asha"))).toHaveLength(1);
  });

  test("pages a stream back to the query's date and reuses it for the next query", async () => {
    const page1 = feed("Search", item("40", "a", "x", "<p>hiring a founding engineer</p>", "Thu, 03 Dec 2026 09:00:00 GMT"));
    const page2 = feed("Search", item("41", "b", "x", "<p>hiring, chief of staff</p>", "Wed, 02 Dec 2026 09:00:00 GMT") + item("42", "c", "x", "<p>hiring founding PM</p>", "Mon, 30 Nov 2026 09:00:00 GMT"));
    const seen: string[] = [];
    const x = nitterXProviders({
      mirrors: ["m.example"], gapMs: 0,
      fetchPage: async (url) => {
        seen.push(url);
        if (url.endsWith("q=hiring")) return { status: 200, body: page1, cursor: "C1" };
        if (url.endsWith("q=hiring&cursor=C1")) return { status: 200, body: page2, cursor: "C2" };
        return { status: 404, body: "" };
      },
    });
    expect((await x.search(`hiring founding since:2026-12-01`, "")).tweets.map((t) => t.id)).toEqual(["40"]);
    expect((await x.search(`hiring ("chief of staff") since:2026-12-01`, "")).tweets.map((t) => t.id)).toEqual(["41"]);
    expect(seen.filter((u) => u.includes("/search/"))).toHaveLength(2);
  });

  test("reads accounts from their own feeds", async () => {
    const x = nitterXProviders({
      mirrors: ["m.example"], gapMs: 0,
      fetchPage: pages({ "/asha/rss": { status: 200, body: feed("Asha Rao / @asha", item("20", "asha", "x", "<p>Hiring: designer</p>", "Thu, 03 Dec 2026 09:00:00 GMT")) } }),
    });
    const result = await x.search(`(from:asha OR from:bob) -filter:retweets -filter:replies since:2026-12-01`, "");
    expect(result.tweets.map((t) => t.id)).toEqual(["20"]);
  });

  test("moves to the next mirror when one is blocked, and fails when all are", async () => {
    const body = feed("Search", item("30", "asha", "x", "<p>hiring</p>", "Thu, 03 Dec 2026 09:00:00 GMT"));
    const x = nitterXProviders({
      mirrors: ["a.example", "b.example"], gapMs: 0,
      fetchPage: async (url) => (url.startsWith("https://a.example") ? { status: 451, body: "" } : url.includes("/search/") ? { status: 200, body } : { status: 404, body: "" }),
    });
    expect((await x.search("hiring", "")).tweets.map((t) => t.id)).toEqual(["30"]);
    const down = nitterXProviders({ mirrors: ["a.example"], gapMs: 0, fetchPage: async () => ({ status: 403, body: "" }) });
    await expect(down.search("hiring", "")).rejects.toThrow(/HTTP 403/);
  });
});
