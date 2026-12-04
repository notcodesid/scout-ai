import { expect, test } from "bun:test";
import { coreKey, isAmbiguousName, isFounder, nameRegex } from "../src/names.ts";
import { candidateSites, findWebsite, foreignDomain, websiteFromArticle } from "../src/website.ts";

test("a company is recognised by its core name, as a whole word", () => {
  expect(nameRegex("Karta AI").test("Co-Founder @ Karta | Razorpay")).toBe(true);
  expect(nameRegex("Kiln AI").test("Kilnworks is hiring")).toBe(false);
  expect(coreKey("Nova Spectral AI")).toBe("novaspectral");
  expect(isAmbiguousName("Cent")).toBe(true);
  expect(isAmbiguousName("Radar Labs")).toBe(true);
  expect(isAmbiguousName("Mochatrade")).toBe(false);
});

test("a founder is matched on full name, ignoring titles; a lone first name never matches", () => {
  expect(isFounder("CA Nitant Desai", ["Nitant Desai"])).toBe(true);
  expect(isFounder("Nitant", ["Nitant Desai"])).toBe(false);
  expect(isFounder("Asha Rao", ["Ravi Menon"])).toBe(false);
  expect(isFounder(null, ["Asha Rao"])).toBe(false);
});

test("likely home pages are tried in order, with the name's own ending first", () => {
  expect(candidateSites("Karta AI").slice(0, 2)).toEqual(["https://karta.ai/", "https://karta.com/"]);
  expect(candidateSites("Bucketlistt.com")[0]).toBe("https://bucketlistt.com/");
  expect(candidateSites("Kilnworks")).toContain("https://getkilnworks.com/");
  expect(candidateSites("PowerUp Money")[0]).toBe("https://powerup.money/");
  expect(candidateSites("AI")).toEqual([]);
  expect(candidateSites("Askel Healthcare", "Finland")).toContain("https://askel.fi/");
  expect(foreignDomain("https://collegesports.in/", "United States")).toBe(true);
  expect(foreignDomain("https://astrobase.in/", "India")).toBe(false);
  expect(foreignDomain("https://acme.com/", "United States")).toBe(false);
  expect(foreignDomain("https://acme.co.uk/", "United Kingdom")).toBe(false);
});

test("a website is accepted only when its page names the company", async () => {
  const pages: Record<string, string> = {
    "https://kilnworks.com/": "Domain for sale | BuyDomains",
    "https://kilnworks.io/": "Kilnworks: tools for potters",
    "https://glazeworks.com/": "Glazeworks | Accounting software",
    "https://glazeworks.io/": "Glazeworks: kilns and glazes for studio potters",
    "https://cent.com/": "Cent | Banking for everyone",
    "https://cent.ai/": "Cent | Preventive healthcare scans",
  };
  const read = async (url: string) => pages[url] ?? null;
  // With nothing known about the company, an unusual name on the page is enough.
  expect(await findWebsite({ company: "Kilnworks" }, read)).toBe("https://kilnworks.io/");
  // A namesake in another business is passed over.
  expect(await findWebsite({ company: "Glazeworks", whatItDoes: "Glazes for potters" }, read)).toBe("https://glazeworks.io/");
  expect(await findWebsite({ company: "Glazeworks", whatItDoes: "Satellite imaging" }, read)).toBeNull();
  expect(await findWebsite({ company: "Nowhere Labs" }, read)).toBeNull();
  // A short name needs a word from what the company does, so the bank is not taken for the health startup.
  expect(await findWebsite({ company: "Cent", whatItDoes: "Preventive healthcare platform" }, read)).toBe("https://cent.ai/");
  expect(await findWebsite({ company: "Cent" }, read)).toBeNull();
  expect(await findWebsite({ company: "Kilnworks" }, async () => { throw new Error("timeout"); })).toBeNull();
});

import { placeOfPost, regionOfPlace } from "../src/places.ts";

test("a place is put in a region from its country, a well-known city or a US state", () => {
  expect([regionOfPlace("Berlin"), regionOfPlace("Austin, TX"), regionOfPlace("Bengaluru, India"), regionOfPlace("Lagos"), regionOfPlace("São Paulo"), regionOfPlace("Dubai | Remote"), regionOfPlace("Sydney")])
    .toEqual(["europe", "north-america", "india", "africa", "latin-america", "middle-east", "oceania"]);
  expect(regionOfPlace("the internet")).toBe("unknown");
  expect(regionOfPlace(null)).toBe("unknown");
  expect(placeOfPost("Hiring a designer, based in London. Hybrid.", "Mumbai")).toEqual({ place: "London", region: "europe", remote: false });
  expect(placeOfPost("Hiring engineers in Singapore and remote.", "")).toMatchObject({ place: "Singapore", region: "asia", remote: true });
  expect(placeOfPost("Hiring a chief of staff, based in Yamanashi.", "Zurich, Switzerland")).toMatchObject({ place: "Yamanashi", region: "unknown" });
});

test("finds the company's site among an article's links", () => {
  const html = `<a href="https://techcrunch.com/x">TC</a> <a href="https://www.linkedin.com/company/pangram">in</a> <a href="https://www.pangram.com/about">Pangram</a> <a href="https://other.ai">Other</a>`;
  expect(websiteFromArticle("Pangram", html, "https://www.siliconrepublic.com/a")).toBe("https://pangram.com/");
  expect(websiteFromArticle("Askel Healthcare", `<a href="https://askel.fi">Askel</a>`, "https://eu-startups.com/a")).toBe("https://askel.fi/");
  expect(websiteFromArticle("Edra", `<a href="https://alleywatch.com/edra">x</a>`, "https://www.alleywatch.com/r")).toBeNull();
});
