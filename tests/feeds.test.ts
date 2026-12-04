import { expect, test } from "bun:test";
import { articleText, looksLikeFunding, parseFeed, plainText, readFeeds, type Feed } from "../src/radar/feeds.ts";

const rss = (items: string) => `<?xml version="1.0"?><rss><channel><title>Outlet</title><link>https://outlet.example.com</link>${items}</channel></rss>`;
const item = (title: string, link: string, date: string, body: string, full = "") =>
  `<item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${date}</pubDate><description><![CDATA[${body}]]></description>${full ? `<content:encoded><![CDATA[${full}]]></content:encoded>` : ""}</item>`;

test("RSS and Atom items are read with their fullest text; unusable ones are left out", () => {
  const items = parseFeed(rss(
    item("Kiln Labs raises €2M seed &amp; hires", "https://outlet.example.com/kiln", "Thu, 03 Dec 2026 09:00:00 GMT", "Short summary", "<p>Kiln Labs has raised <b>€2&nbsp;million</b> in a seed round.</p><script>track()</script><p>It makes tools for potters.</p>")
    + item("No link", "", "Thu, 03 Dec 2026 09:00:00 GMT", "x")
    + item("Local file", "http://localhost/x", "Thu, 03 Dec 2026 09:00:00 GMT", "x"),
  ));
  expect(items).toEqual([{ url: "https://outlet.example.com/kiln", title: "Kiln Labs raises €2M seed & hires", publishedDate: "2026-12-03T09:00:00.000Z", text: "Kiln Labs has raised €2 million in a seed round.\nIt makes tools for potters." }]);
  const atom = parseFeed(`<feed><entry><title>Loom secures $3M</title><link rel="alternate" href="https://outlet.example.com/loom"/><updated>2026-12-02T10:00:00Z</updated><summary>Loom secures $3M seed.</summary></entry></feed>`);
  expect(atom).toEqual([{ url: "https://outlet.example.com/loom", title: "Loom secures $3M", publishedDate: "2026-12-02T10:00:00.000Z", text: "Loom secures $3M seed." }]);
  expect(plainText("Fish &amp;amp; chips &#8217;n&#x27; peas")).toBe("Fish & chips ’n' peas");
  expect(articleText("<html><nav>Menu</nav><article><h1>Kiln raises</h1><p>Body text.</p></article><footer>©</footer></html>")).toBe("Kiln raises\nBody text.");
});

test("the word filter keeps funding announcements and roundups, and drops the rest", () => {
  for (const title of [
    "Derive Raises $2.7M Seed", "Finnish biodegradable knee implant startup Askel Healthcare raises €10M", "VedaNova raises $200K in pre-seed round at $3 Mn valuation",
    "AI Startup Isomorph Nets $3.5 Mn To Accelerate GTM Efforts", "Munich’s Olivaw raises b2venture-led seed round to unify robot fleets", "Egyptian e-health startup Yodawy banks $10m funding",
    "The New York Tech Daily Funding Report: 12/3/2026", "Five ANZ startups that raised $232.7 million this week", "Anubal Fusion Bags ₹25 Cr To Advance Nuclear Fusion R&D",
  ]) expect([title, looksLikeFunding(title)]).toEqual([title, true]);
  for (const title of [
    "Can AI be secure? It depends on where it runs", "Acme acquires Kiln for $40M", "InCred Sets ₹123-₹130 IPO Price Band, Eyes $1 Bn Valuation", "Sequoia closes new fund at $2B",
    "A telemarketer refused to keep his webcam on for nine hours", "NetApp Reports Record $2.30 Billion In Q2 Revenue And Raises Guidance", "13 cybersecurity startups to watch",
  ]) expect([title, looksLikeFunding(title)]).toEqual([title, false]);
  // The summary can supply the amount the headline leaves out.
  expect(looksLikeFunding("SUK-M Bags Funding To Develop Nuclear Power", "The startup raised $4 Mn in a seed round")).toBe(true);
});

test("feeds are read together; old and off-topic stories are dropped, thin ones are fetched in full", async () => {
  const feeds: Feed[] = [{ url: "https://a.example.com/feed", region: "europe" }, { url: "https://b.example.com/feed", region: "india", country: "India" }, { url: "https://down.example.com/feed", region: "asia" }];
  const long = "Kiln Labs has raised €2 million in a seed round led by Fixture Ventures. ".repeat(12);
  const fetched: string[] = [];
  const fetchText = async (url: string) => {
    fetched.push(url);
    if (url === "https://a.example.com/feed") return rss(
      item("Kiln Labs raises €2M seed", "https://a.example.com/kiln", "Thu, 03 Dec 2026 09:00:00 GMT", "Summary", long)
      + item("Old Co raises $1M seed", "https://a.example.com/old", "Mon, 02 Nov 2026 09:00:00 GMT", "Old Co raises $1M seed round")
      + item("Why founders burn out", "https://a.example.com/essay", "Thu, 03 Dec 2026 09:00:00 GMT", "An essay"));
    if (url === "https://b.example.com/feed") return rss(
      item("Loom raises Rs 7 Cr in seed round", "https://b.example.com/loom", "Thu, 03 Dec 2026 08:00:00 GMT", "Loom raises Rs 7 Cr in seed round")
      + item("Kiln Labs raises €2M seed", "https://a.example.com/kiln", "Thu, 03 Dec 2026 09:00:00 GMT", "Duplicate link"));
    if (url === "https://b.example.com/loom") return `<html><article><p>${"Loom, a Pune startup, raised Rs 7 crore in a seed round. ".repeat(15)}</p></article></html>`;
    throw new Error("HTTP 503");
  };
  const run = await readFeeds(fetchText, new Date("2026-12-01T00:00:00Z"), feeds);
  expect(run).toMatchObject({ feeds: 3, items: 5, matched: 2 });
  expect(run.feedsFailed).toEqual(["down.example.com: HTTP 503"]);
  expect(run.articles.map((a) => [a.url, a.region, a.country])).toEqual([["https://a.example.com/kiln", "europe", null], ["https://b.example.com/loom", "india", "India"]]);
  expect(run.articles[0]!.text).toStartWith("Kiln Labs raises €2M seed\nKiln Labs has raised €2 million");
  // Only the thin story's page was fetched.
  expect(fetched.filter((u) => !u.endsWith("/feed"))).toEqual(["https://b.example.com/loom"]);
  expect(run.articles[1]!.text).toContain("a Pune startup");
});
