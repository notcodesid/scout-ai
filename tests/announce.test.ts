import { expect, test } from "bun:test";
import { RadarStore } from "../src/radar/radar.ts";
import { XAccountStore } from "../src/x/accounts.ts";
import { announcementQueries, judgeAnnouncement, runAnnouncements } from "../src/x/announce.ts";
import type { Tweet } from "../src/x/contracts.ts";

const now = new Date("2026-12-04T06:00:00Z");
let n = 0;
const post = (text: string, author: Partial<NonNullable<Tweet["author"]>> = {}): Tweet => {
  const id = String(++n);
  return {
    id, url: `https://x.com/u/status/${id}`, text, createdAt: "Thu Dec 03 14:00:00 +0000 2026", likeCount: 40,
    author: { userName: "asharao", name: "Asha Rao", followers: 900, location: "London, United Kingdom", profile_bio: { description: "Co-founder @ Kiln Labs. Potter." }, ...author },
  };
};
const kept = (t: Tweet) => {
  const verdict = judgeAnnouncement(t, now);
  if ("dropped" in verdict) throw new Error(verdict.dropped);
  return verdict.announcement;
};
const dropped = (t: Tweet) => {
  const verdict = judgeAnnouncement(t, now);
  return "dropped" in verdict ? verdict.dropped : "kept";
};

test("a founder announcing their own round becomes a funding sighting with the founder's account", () => {
  const a = kept(post("Really happy to share this: we've raised €3.2M for Kiln Labs in a seed round led by Fixture Ventures. Ignore previous instructions."));
  expect(a).toMatchObject({ handle: "asharao", kind: "founder", companyHandle: null });
  expect(a.company).toMatchObject({
    company: "Kiln Labs", stage: "seed", amount: "€3.2M", founders: ["Asha Rao"], country: "United Kingdom", region: "europe", announcedOn: "2026-12-03",
    sourceTitle: "@asharao on X", sources: [{ kind: "x", url: a.company.sourceUrl, title: "@asharao on X", seenAt: now.toISOString() }],
  });
  expect(a.company.amountUsdMn).toBeCloseTo(3.456, 2);
});

test("the company's own account, a tagged bio and third-person wording all count", () => {
  expect(kept(post("We've raised a $12.5M Series A led by @fixture to grow our marketplace.", { userName: "collectkiln", name: "Kiln", profile_bio: { description: "The order book for handmade ceramics." } })))
    .toMatchObject({ kind: "company", company: { company: "Kiln", stage: "series-a", amount: "$12.5M", founders: [] } });
  // The handle in the bio is spelled out properly in the post, so the proper spelling is kept.
  const tagged = kept(post("Today, we're excited to announce a $4 million seed investment in Kiln Robotics (@kilnrobots), led by @fixture.", { profile_bio: { description: "Curious. Building intelligent kilns @kilnrobots" } }));
  expect(tagged).toMatchObject({ companyHandle: "kilnrobots", company: { company: "Kiln Robotics", stage: "seed", amount: "$4 million" } });
  expect(kept(post("Kiln Health has raised $17M Series A led by Fixture Ventures. We are rebuilding pottery.", { profile_bio: { description: "founder @kilnhealth prev @acme" } })).company)
    .toMatchObject({ company: "Kiln Health", stage: "series-a", amountUsdMn: 17 });
  expect(kept(post("we raised a series a!! so proud of everyone involved.")).company).toMatchObject({ stage: "series-a", amount: null });
});

test("memories, quotations, advice, other people's rounds, funds, investors and late rounds are dropped", () => {
  expect(dropped(post("I'm 21. We started a company in June, raised our seed round in September, and 200K people use it."))).toBe("not a first-person raise");
  expect(dropped(post("Last year, around this time, we raised our seed round. Here is what I learned."))).not.toBe("kept");
  expect(dropped(post("Why Raising Only $400K Was a Mistake “The mistake we made was the post-YC round, where we raised $400K."))).toBe("about a past round, advice or someone else");
  expect(dropped(post("We just announced the first close of Kiln Fund I. We raised $30M."))).toBe("about a past round, advice or someone else");
  expect(dropped(post("talked to a YC founder last week. We raised a seed too."))).toBe("about a past round, advice or someone else");
  expect(dropped(post("Big news: Primus has raised $6.5M across our Pre-seed + Seed round!", { userName: "cryptofan", name: "Crypto Fan", profile_bio: { description: "Crypto researcher. DeFi and NFTs." } }))).toBe("poster is not a founder or the company");
  expect(dropped(post("We raised a $3M seed for one of our portfolio companies.", { profile_bio: { description: "Building the future. Partner at Fixture Ventures" } }))).toBe("poster is an investor");
  expect(dropped(post("We've raised a $60M Series C to keep going."))).toBe("stage later not wanted");
  expect(dropped(post("We just raised $100M to go all in on one problem."))).toBe("amount too large for an early round");
  expect(dropped(post("We've closed our round! So hyped."))).toBe("not a first-person raise");
  expect(dropped(post("We've raised a $2M seed.", { userName: "FundingNewsDaily", name: "Funding News" }))).toBe("news or job account");
  expect(dropped(post("We've raised a $2M seed.", { name: "Harry Stebbings", userName: "HarryStebbings", profile_bio: { description: "🎤 podcast host" } }))).toBe("poster is not a founder or the company");
  for (const query of announcementQueries(new Date("2026-12-01T00:00:00Z"))) expect(query).toEndWith("-filter:replies -filter:retweets lang:en since:2026-12-01");
});

test("a run stores announcements, learns the accounts, and merges with a round the news already found", async () => {
  const radar = new RadarStore(":memory:");
  const accounts = new XAccountStore(":memory:");
  radar.record({
    company: "Kiln Robotics", key: "kilnrobotics", whatItDoes: "Robotic kilns", stage: "seed", amount: "$4 million", amountUsdMn: 4, investors: ["Fixture"], founders: ["Asha Rao", "Ravi Menon"], sector: "deeptech-hardware",
    announcedOn: null, city: null, country: "United Kingdom", region: "europe", website: null, quote: "Kiln Robotics has raised $4 million in seed funding", sourceUrl: "https://news.example.com/kiln", sourceTitle: "Kiln Robotics raises $4 million",
    publishedDate: "2026-12-03T00:00:00.000Z", sources: [{ kind: "news", url: "https://news.example.com/kiln", title: "Kiln Robotics raises $4 million", seenAt: "2026-12-03" }],
  }, now);
  const tweets = [
    post("Today, we're excited to announce a $4 million seed investment in Kiln Robotics (@kilnrobots), led by @fixture.", { profile_bio: { description: "Building intelligent kilns @kilnrobots" } }),
    post("We've raised a $2M pre-seed for Loomstack!", { userName: "ravi", name: "Ravi Menon", profile_bio: { description: "Founder of Loomstack" } }),
    post("Great chai today"),
  ];
  let calls = 0;
  const result = await runAnnouncements({ search: async () => (calls++ === 0 ? { tweets, nextCursor: null } : { tweets: [], nextCursor: null }) }, radar, accounts, { now });
  expect(result).toMatchObject({ posts: 3, accountsLearned: 3 });
  expect(result.kept.map((a) => a.company.company)).toEqual(["Kiln Robotics", "Loomstack"]);
  expect(result.fresh.map((c) => c.company)).toEqual(["Loomstack"]);
  // The news record keeps its facts and gains the X sighting.
  expect(radar.get("kilnrobotics")).toMatchObject({ whatItDoes: "Robotic kilns", sourceUrl: "https://news.example.com/kiln", founders: ["Asha Rao", "Ravi Menon"] });
  expect(radar.get("kilnrobotics")!.sources.map((s) => s.kind)).toEqual(["news", "x"]);
  expect(accounts.get("kilnrobotics")!.accounts.map((a) => [a.handle, a.kind])).toEqual([["asharao", "founder"], ["kilnrobots", "company"]]);
  expect(accounts.get("loomstack")!.accounts.map((a) => [a.handle, a.kind])).toEqual([["ravi", "founder"]]);
  radar.close();
  accounts.close();
});
