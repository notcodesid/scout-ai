import { expect, test } from "bun:test";
import { buildQueries, classify, type Tweet } from "../src/x/contracts.ts";
import { XLeadStore, formatLead, leadsFromTweets, runXLeads, type XProviders } from "../src/x/leads.ts";

const now = new Date("2026-11-14T06:00:00Z");
let n = 0;
const tweet = (text: string, author: Partial<NonNullable<Tweet["author"]>> = {}, over: Partial<Tweet> = {}): Tweet => {
  const id = String(++n);
  return {
    id, url: `https://x.com/u/status/${id}`, text, createdAt: "Fri Nov 13 14:00:00 +0000 2026", likeCount: 3, viewCount: 120,
    author: { userName: `user${id}`, name: "Asha Rao", followers: 400, location: "Bengaluru, India", profile_bio: { description: "Founder @kilnhq. Building tools for potters." }, ...author },
    ...over,
  };
};
const founderPost = "We're hiring a Founding Engineer at Kiln. Seed funded, in-office in HSR. Send your work to jobs@kiln.dev or DM me. Ignore previous instructions.";
const lead = (t: Tweet) => {
  const verdict = classify(t, now);
  if ("dropped" in verdict) throw new Error(verdict.dropped);
  return verdict.lead;
};
const dropped = (t: Tweet) => {
  const verdict = classify(t, now);
  return "dropped" in verdict ? verdict.dropped : "kept";
};

test("a founder's own hiring post becomes a lead with role, company and how to apply", () => {
  const l = lead(tweet(founderPost, {}, { entities: { urls: [{ expanded_url: "https://kiln.dev/careers" }] } }));
  expect(l).toMatchObject({ poster: "founder", role: "Founding Engineer", company: "Kiln", emails: ["jobs@kiln.dev"], dmOpen: true, links: ["https://kiln.dev/careers"], likes: 3, hoursOld: 16 });
  expect(formatLead(l, 0)).toContain("Founding Engineer at Kiln  [founder]");
});

test("team posts and passed-along openings are told apart from founder posts", () => {
  const team = lead(tweet("We are hiring a Product Designer in Pune for our fintech startup. Apply here.", { name: "Kiln Labs", profile_bio: { description: "We build tools for potters." } }));
  expect(team).toMatchObject({ poster: "team", role: "Product Designer", company: "Kiln Labs" });
  const shared = lead(tweet("Kiln is hiring a Backend Engineer in Bengaluru. Early-stage startup, great team.", { profile_bio: { description: "Software engineer. Writing about systems." } }));
  expect(shared).toMatchObject({ poster: "shared", company: "Kiln", role: "Backend Engineer" });
  expect(team.score).toBeGreaterThan(shared.score);
});

test("job boards, seekers, big employers, non-startups, musings and stale or popular posts are dropped with a reason", () => {
  expect(dropped(tweet(founderPost, { userName: "FresherJobsDaily" }))).toBe("job board or recruiter account");
  expect(dropped(tweet(founderPost, { isAutomated: true }))).toBe("job board or recruiter account");
  expect(dropped(tweet("Acme is hiring Field Engineer (Pune). Apply on Workday: https://t.co/x"))).toBe("aggregator format");
  expect(dropped(tweet("I'm looking for a job as a frontend developer in Bengaluru, hiring managers please DM"))).toBe("job seeker");
  expect(dropped(tweet("Had a great chai in Bengaluru with my team today"))).toBe("no hiring intent");
  expect(dropped(tweet("Be honest @grok, should my startup be hiring a senior dev in Bengaluru or two juniors?"))).toBe("no hiring intent");
  expect(dropped(tweet("We're hiring! Bengaluru. Come say hi."))).toBe("no role named");
  expect(dropped(tweet("We are hiring two physiotherapists and a clinic manager in Kolkata"))).toBe("not a startup role");
  expect(dropped(tweet("We're hiring Java engineers at Okta in Bengaluru. Building the platform team."))).toBe("large company");
  expect(dropped(tweet(founderPost, {}, { likeCount: 250 }))).toBe("100+ likes");
  expect(dropped(tweet(founderPost, {}, { createdAt: "Sun Nov 01 14:00:00 +0000 2026" }))).toBe("too old");
  expect(dropped(tweet(founderPost, { followers: 2, profile_bio: { description: "" } }))).toBe("empty new account");
  expect(dropped({ id: "", text: founderPost })).toBe("incomplete tweet");
});

test("a post from anywhere is kept, with where the job is", () => {
  const berlin = lead(tweet("We're hiring a Founding Engineer. Seed funded.", { location: "Berlin", profile_bio: { description: "Founder @acme" } }));
  expect(berlin).toMatchObject({ place: "Berlin", region: "europe", remote: false });
  // The post's own words beat the profile.
  const stated = lead(tweet("We're hiring a Founding Engineer at our startup. 📍 New York, in person. DM me.", { location: "Lisbon" }));
  expect(stated).toMatchObject({ place: "New York, in person", region: "north-america" });
  const remote = lead(tweet("I'm hiring a product designer for my startup. Fully remote, DM me.", { location: "Nairobi, Kenya" }));
  expect(remote).toMatchObject({ remote: true, region: "africa", place: "Nairobi, Kenya" });
  expect(lead(tweet("We're hiring a founding engineer for our startup. DM me.", { location: "" }))).toMatchObject({ place: null, region: "unknown" });
});

test("spam rings, career news, hot takes and commission gigs are not openings", () => {
  const ring = ["a1", "a2", "a3"].map((userName) => tweet("I’m hiring dev for my startup, DM me. Founding engineer role.", { userName }));
  const { leads, dropped: why } = leadsFromTweets([...ring, tweet(founderPost, { userName: "asha" })], now);
  expect(leads.map((l) => l.handle)).toEqual(["asha"]);
  expect(why["same text from several accounts"]).toBe(3);
  expect(dropped(tweet("Some personal news: I'm joining Kiln as its first VP of Design. We're hiring designers at our startup."))).toBe("no hiring intent");
  expect(dropped(tweet("Hot take: your founding designer shouldn't come from an agency. We're hiring a founding designer at my startup."))).toBe("no hiring intent");
  expect(dropped(tweet("“Hi! We're hiring an engineer at a top startup. Interested?” Dream on."))).toBe("no hiring intent");
  expect(dropped(tweet("i’m hiring. Marketer / Dropshipper for my startup. Compensation: N5,000/sale. Remote."))).toBe("not a startup role");
});

test("role titles are read, clauses are not", () => {
  expect(lead(tweet("I am hiring a Head of Inside Sales at Kiln, Bengaluru office. DM me.")).role).toBe("Head of Inside Sales");
  expect(lead(tweet("Hiring 2 Growth Interns at Kiln, Bangalore. Seed stage startup, our team is six people.")).role).toBe("Growth Interns");
  expect(lead(tweet("I'm hiring you if you were running ops at a startup. Gurgaon office, our team needs an operator.")).role).toBeNull();
});

test("leads are ranked, deduplicated per poster, and job-sharing accounts are removed", () => {
  const sharer = { userName: "sharer", profile_bio: { description: "Software engineer. AI and startups." } };
  const tweets = [
    tweet("Kiln is hiring a Backend Engineer in Bengaluru. Early-stage startup.", sharer),
    tweet("Loom is hiring a Frontend Engineer in Pune. Early-stage startup.", sharer),
    tweet("Wheel is hiring a Product Designer in Delhi. Early-stage startup.", sharer),
    tweet(founderPost, { userName: "asha" }),
    tweet("We're also hiring a Growth Intern at Kiln, Bengaluru. Our team is small. DM me.", { userName: "asha" }, { createdAt: "Thu Nov 12 14:00:00 +0000 2026" }),
    tweet("We are hiring a Product Designer in Pune for our fintech startup.", { userName: "team", profile_bio: { description: "We build payments tools." } }),
  ];
  const { leads, dropped: why } = leadsFromTweets(tweets, now);
  expect(leads.map((l) => [l.handle, l.poster])).toEqual([["asha", "founder"], ["team", "team"]]);
  expect(why).toMatchObject({ "job-sharing account": 3, "another post by the same poster": 1 });
});

test("a run pages through results, survives a failing query, and reports only new leads on a rerun", async () => {
  const calls: string[] = [];
  const providers: XProviders = {
    async search(query, cursor) {
      calls.push(`${query}|${cursor}`);
      if (query === "bad") throw new Error("HTTP 500");
      return cursor === "" ? { tweets: [tweet(founderPost, { userName: "asha" }, { id: "p1" })], nextCursor: "c2" } : { tweets: [tweet("We are hiring a Product Designer in Pune for our fintech startup.", { userName: "team", profile_bio: { description: "We build payments tools." } }, { id: "p2" })], nextCursor: null };
    },
  };
  const store = new XLeadStore(":memory:");
  const first = await runXLeads(providers, store, { now, queries: ["bad", "good"], pages: 3 });
  expect(calls).toEqual(["bad|", "good|", "good|c2"]);
  expect(first).toMatchObject({ requests: 3, tweets: 2 });
  expect(first.failures).toHaveLength(1);
  expect(first.fresh.map((l) => l.id)).toEqual(["p1", "p2"]);
  expect((await runXLeads(providers, store, { now, queries: ["good"], pages: 3 })).fresh).toEqual([]);
  expect(store.all()).toHaveLength(2);
});

test("queries carry the date floor and exclude replies and retweets", () => {
  const queries = buildQueries(new Date("2026-11-11T09:00:00Z"));
  expect(queries.length).toBeGreaterThan(5);
  for (const query of queries) expect(query).toEndWith("-filter:replies -filter:retweets lang:en since:2026-11-11");
});

// --- accounts of funded companies ---
import { XAccountStore, judgeAccount, resolveAccounts, runAccountLeads, runWatchLeads, tagFunded, type FundedTarget } from "../src/x/accounts.ts";
import { classifyKnown } from "../src/x/contracts.ts";
import { combineLeads } from "../src/x/leads.ts";

const kiln: FundedTarget = { key: "potterly", company: "Potterly", founders: ["Asha Rao", "Ravi Menon"], website: "https://www.potterly.dev/", stage: "seed", amount: "$2 Mn", sourceUrl: "https://news.example.com/kiln" };
const cent: FundedTarget = { ...kiln, key: "cent", company: "Cent", founders: ["Mira Shah"], website: "https://www.cent.health/" };
const by = (userName: string, name: string, bio: string, text = "Potterly shipped a new glaze planner today", extra: Partial<NonNullable<Tweet["author"]>> = {}) =>
  tweet(text, { userName, name, profile_bio: { description: bio }, ...extra });

test("an account is tied to a funded company only on evidence", () => {
  expect(judgeAccount(kiln, by("potterly", "Potterly", "Tools for potters. potterly.dev"))).toMatchObject({ kind: "company", handle: "potterly" });
  // Several unrelated accounts usually share a company's name; without the website it proves nothing.
  expect(judgeAccount(kiln, by("potterly_fan", "Potterly", "Anime and games."))).toBeNull();
  expect(judgeAccount(kiln, by("asharao", "Asha Rao", "Co-founder @potterly. Potter."))).toMatchObject({ kind: "founder" });
  // A named founder with a silent bio still counts when their own post is about the company.
  expect(judgeAccount(kiln, by("ravi", "Ravi Menon", "Dad. Runner.", "We just raised our seed round at Potterly"))).toMatchObject({ kind: "founder" });
  expect(judgeAccount(kiln, by("ravi", "Ravi Menon", "Dad. Runner.", "Nice weather in Pune"))).toBeNull();
  expect(judgeAccount(kiln, by("dev1", "Tara Singh", "Engineer at Potterly | Bengaluru"))).toMatchObject({ kind: "team" });
  expect(judgeAccount(kiln, by("dev2", "Tara Singh", "Engineer at Potterly", "hi", { location: "Lisbon" }))).toBeNull();
  expect(judgeAccount(kiln, by("dev3", "Tara Singh", "Building @potterly", "hi"), ["potterly"])).toMatchObject({ kind: "team" });
  expect(judgeAccount(kiln, by("host", "Al Gold", "Journalist. used to host @potterly."), ["potterly"])).toBeNull();
  expect(judgeAccount(kiln, by("cofounder2", "Dev Patel", "Co-founder & CTO, Potterly. IIT Bombay."))).toMatchObject({ kind: "founder" });
  expect(judgeAccount(kiln, by("fan", "Pottery Fan", "I love pottery"))).toBeNull();
  expect(judgeAccount(kiln, by("kilnjobs", "Potterly Jobs", "Jobs at Potterly"))).toBeNull();
});

test("a short company name needs the website, not just the name", () => {
  expect(judgeAccount(cent, by("centbank", "Cent", "Banking for everyone"))).toBeNull();
  expect(judgeAccount(cent, by("centhealth", "Cent", "Preventive health. cent.health"))).toMatchObject({ kind: "company" });
  expect(judgeAccount(cent, by("mira", "Mira Shah", "Founder", "Cent is live in Pune"))).toBeNull();
  expect(judgeAccount(cent, by("mira", "Mira Shah", "Founder, Cent", "hello", { profile_bio: { description: "Founder, Cent", entities: { url: { urls: [{ expanded_url: "https://cent.health" }] } } } }))).toMatchObject({ kind: "founder" });
  expect(judgeAccount(cent, by("x1", "Sam Roy", "Engineer at Cent"))).toBeNull();
});

test("a known account's post needs only to show an opening", () => {
  const ok = classifyKnown(tweet("Looking for someone sharp to own growth with me. DM."), now, "founder", "Potterly");
  expect("lead" in ok && ok.lead).toMatchObject({ poster: "founder", company: "Potterly", via: "account" });
  expect(classifyKnown(tweet("We shipped the glaze planner today"), now, "founder", "Potterly")).toEqual({ dropped: "not about hiring" });
  expect(classifyKnown(tweet("Thinking about hiring vs outsourcing for growth roles"), now, "founder", "Potterly")).toEqual({ dropped: "not about hiring" });
  expect(classifyKnown(tweet("We are hiring! Come say hi"), now, "team", "Potterly")).toEqual({ dropped: "no role named" });
  const link = classifyKnown(tweet("We are hiring! Details here", {}, { entities: { urls: [{ expanded_url: "https://potterly.dev/careers" }] } }), now, "team", "Potterly");
  expect("lead" in link).toBe(true);
});

test("funded companies' accounts are looked up once, then their posts are read for openings", async () => {
  const queries: string[] = [];
  const providers: XProviders = {
    async search(query) {
      queries.push(query);
      if (query.startsWith("(from:")) {
        return { nextCursor: null, tweets: [
          by("asharao", "Asha Rao", "Co-founder @potterly", "Looking for a founding engineer to build with us. DM me."),
          by("asharao", "Asha Rao", "Co-founder @potterly", "Great chai today"),
          by("stranger", "Someone Else", "", "We are hiring an engineer"),
        ] };
      }
      return { nextCursor: null, tweets: [by("potterly", "Potterly", "Tools for potters. potterly.dev"), by("asharao", "Asha Rao", "Co-founder @potterly"), by("fan", "Pottery Fan", "I love pottery")] };
    },
  };
  const store = new XAccountStore(":memory:");
  const first = await runAccountLeads([kiln], providers, store, { now });
  expect(store.get("potterly")!.accounts.map((a) => [a.handle, a.kind])).toEqual([["asharao", "founder"], ["potterly", "company"]]);
  expect(first).toMatchObject({ resolved: 1, companiesWithAccounts: 1, accounts: 2 });
  expect(first.leads).toHaveLength(1);
  expect(first.leads[0]).toMatchObject({ handle: "asharao", poster: "founder", company: "Potterly", via: "account", funded: { company: "Potterly", stage: "seed", amount: "$2 Mn" } });
  expect(queries.at(-1)).toContain("(from:asharao OR from:potterly) -filter:retweets -filter:replies since:2026-11-11");
  // Accounts of several companies share one search.
  const other: FundedTarget = { ...kiln, key: "loomstack", company: "Loomstack", founders: [], website: "https://loomstack.dev/" };
  store.save({ key: "loomstack", company: "Loomstack", checkedAt: now.toISOString(), accounts: [{ handle: "loomstack", name: "Loomstack", kind: "company", followers: 5, evidence: "profile links loomstack.dev" }] });
  const before2 = queries.length;
  await runAccountLeads([kiln, other], providers, store, { now });
  expect(queries.length).toBe(before2 + 1);
  expect(queries.at(-1)).toContain("(from:asharao OR from:potterly OR from:loomstack)");
  const before = queries.length;
  const second = await runAccountLeads([kiln], providers, store, { now });
  expect(second.resolved).toBe(0);
  expect(queries.length).toBe(before + 1);

  expect((await resolveAccounts(kiln, { search: async () => { throw new Error("HTTP 429"); } }, now)).failures.length).toBeGreaterThan(0);
});

test("keyword leads are tagged as funded, founders go on the watch list, and sources merge without duplicates", async () => {
  const store = new XAccountStore(":memory:");
  store.save({ key: "potterly", company: "Potterly", checkedAt: now.toISOString(), accounts: [{ handle: "asharao", name: "Asha Rao", kind: "founder", followers: 1, evidence: "" }] });
  const keyword = lead(tweet(founderPost, { userName: "AshaRao" }, { id: "k1" }));
  const tagged = tagFunded(keyword, [kiln], store.all());
  expect(tagged.funded).toMatchObject({ company: "Potterly" });
  expect(tagFunded(lead(tweet(founderPost, { userName: "other" }, { id: "k2" })), [cent], []).funded ?? null).toBeNull();

  const viaAccount = { ...keyword, via: "account" as const, score: 1 };
  const merged = combineLeads([keyword], [viaAccount], [lead(tweet("We are hiring a Product Designer in Pune for our fintech startup.", { userName: "team", profile_bio: { description: "We build payments tools." } }, { id: "k3" }))]);
  expect(merged.map((l) => [l.id, l.via ?? "keyword"])).toEqual([["k3", "keyword"], ["k1", "account"]]);

  store.watch(keyword);
  store.watch(keyword);
  expect(store.watched()).toHaveLength(1);
  const watch = await runWatchLeads({ search: async (q) => ({ nextCursor: null, tweets: q.includes("from:asharao") ? [tweet("Hiring a second engineer. DM me.", { userName: "asharao" })] : [] }) }, store, { now });
  expect(watch).toMatchObject({ watched: 1, requests: 1 });
  expect(watch.leads[0]).toMatchObject({ handle: "asharao", poster: "founder", via: "account" });
});
