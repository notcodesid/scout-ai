import { expect, test } from "bun:test";
import { RadarStore } from "../src/radar/radar.ts";
import { companyName, fromFormD, parseFormD, rejectFormD, runSec, skipHit, type FilingHit, type SecProviders } from "../src/radar/sec.ts";

const now = new Date("2026-12-04T06:00:00Z");
const person = (first: string, last: string, ...roles: string[]) =>
  `<relatedPersonInfo><relatedPersonName><firstName>${first}</firstName><lastName>${last}</lastName></relatedPersonName><relatedPersonRelationshipList>${roles.map((r) => `<relationship>${r}</relationship>`).join("")}</relatedPersonRelationshipList></relatedPersonInfo>`;
const formD = (over: Partial<Record<"name" | "type" | "year" | "industry" | "sold" | "offered" | "securities" | "sale" | "submission" | "state" | "extra", string>> = {}) => `<?xml version="1.0"?>
<edgarSubmission><submissionType>${over.submission ?? "D"}</submissionType>
<primaryIssuer><cik>0002168463</cik><entityName>${over.name ?? "KILN LABS, INC."}</entityName>
<issuerAddress><street1>1 Clay St</street1><city>SOMERVILLE</city><stateOrCountry>MA</stateOrCountry><stateOrCountryDescription>${over.state ?? "MASSACHUSETTS"}</stateOrCountryDescription></issuerAddress>
<entityType>${over.type ?? "Corporation"}</entityType><yearOfInc><withinFiveYears>true</withinFiveYears><value>${over.year ?? "2024"}</value></yearOfInc></primaryIssuer>
<relatedPersonsList>${person("ASHA", "RAO", "Executive Officer", "Director")}${person("Ravi", "Menon", "Executive Officer")}${person("Vera", "Capital", "Director")}</relatedPersonsList>
<offeringData><industryGroup><industryGroupType>${over.industry ?? "Other Technology"}</industryGroupType>${over.extra ?? ""}</industryGroup>
<typeOfFiling><newOrAmendment><isAmendment>false</isAmendment></newOrAmendment><dateOfFirstSale><value>${over.sale ?? "2026-11-25"}</value></dateOfFirstSale></typeOfFiling>
<typesOfSecuritiesOffered>${over.securities ?? "<isEquityType>true</isEquityType>"}</typesOfSecuritiesOffered>
<offeringSalesAmounts><totalOfferingAmount>${over.offered ?? "4500000"}</totalOfferingAmount><totalAmountSold>${over.sold ?? "4250000"}</totalAmountSold><totalRemaining>250000</totalRemaining></offeringSalesAmounts></offeringData></edgarSubmission>`;
const hit = (over: Partial<FilingHit> = {}): FilingHit => ({ accession: "0002168463-26-000001", cik: "0002168463", name: "KILN LABS, INC.", filedOn: "2026-12-03", items: ["06B"], ...over });

test("a Form D is read into company, amount, date, place and people", () => {
  const form = parseFormD(formD())!;
  expect(form).toMatchObject({ issuer: "KILN LABS, INC.", entityType: "Corporation", yearIncorporated: 2024, city: "SOMERVILLE", stateOrCountry: "MASSACHUSETTS", industry: "Other Technology", amendment: false, firstSale: "2026-11-25", instrument: "equity", offered: 4_500_000, sold: 4_250_000, pooledFund: false });
  expect(form.people).toEqual([{ name: "ASHA RAO", roles: ["Executive Officer", "Director"] }, { name: "Ravi Menon", roles: ["Executive Officer"] }, { name: "Vera Capital", roles: ["Director"] }]);
  expect(parseFormD("<html>not a filing</html>")).toBeNull();
  expect(parseFormD(formD({ offered: "Indefinite" }))!.offered).toBeNull();

  const company = fromFormD(form, hit(), now);
  expect(company).toMatchObject({
    company: "Kiln Labs", key: "kiln", stage: "unknown", amount: "$4,250,000", amountUsdMn: 4.25, sector: "software-ai", announcedOn: "2026-11-25",
    city: "Somerville", country: "United States", region: "north-america", founders: ["Asha Rao", "Ravi Menon"],
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/2168463/000216846326000001/", publishedDate: "2026-12-03T00:00:00.000Z",
  });
  expect(company.sources).toEqual([{ kind: "filing", url: company.sourceUrl, title: "SEC Form D: KILN LABS, INC.", seenAt: now.toISOString() }]);
  expect(company.quote).toContain("$4,250,000 sold of $4,500,000 offered");
  expect(fromFormD(parseFormD(formD({ state: "ISRAEL" }))!, hit(), now)).toMatchObject({ country: "Israel", region: "middle-east" });
});

test("only early equity rounds at young operating companies are kept", () => {
  const why = (over: Parameters<typeof formD>[0]) => rejectFormD(parseFormD(formD(over))!, "2026-12-03");
  expect(why({})).toBeNull();
  expect(why({ submission: "D/A" })).toBe("amendment to an earlier filing");
  expect(why({ name: "Kiln Ventures Fund LLC - Series 8" })).toBe("fund or holding vehicle");
  expect(why({ extra: "<investmentFundInfo><investmentFundType>Venture Capital Fund</investmentFundType></investmentFundInfo>" })).toBe("fund or holding vehicle");
  expect(why({ type: "Limited Liability Company" })).toBe("not a corporation (Limited Liability Company)");
  expect(why({ industry: "Residential" })).toBe("industry not kept (Residential)");
  // SAFEs and convertible rounds are how the youngest startups raise; a plain loan is not a round.
  expect(why({ securities: "<isOtherType>true</isOtherType><descriptionOfOtherType>Simple Agreement for Future Equity (SAFE)</descriptionOfOtherType>" })).toBeNull();
  expect(why({ securities: "<isDebtType>true</isDebtType><isOptionToAcquireType>true</isOptionToAcquireType>" })).toBeNull();
  expect(why({ securities: "<isDebtType>true</isDebtType>" })).toBe("a loan, not an investment round");
  expect(why({ securities: "<isOtherType>true</isOtherType><descriptionOfOtherType>Membership units</descriptionOfOtherType>" })).toBe("kind of security not recognised");
  expect(why({ sale: "2026-05-01" })).toBe("round started long before the filing");
  expect(why({ sold: "100000" })).toBe("amount sold too small or not stated");
  expect(why({ sold: "0" })).toBe("amount sold too small or not stated");
  expect(why({ sold: "90000000" })).toBe("amount too large for an early round");
  expect(why({ year: "2005" })).toBe("company too old for an early round");
  expect(skipHit(hit({ items: ["06B", "3C", "3C.1"] }))).toBe("fund exemption");
  expect(skipHit(hit({ name: "New Legacy Talon Holdings" }))).toBe("name of a fund or holding vehicle");
  expect(skipHit(hit())).toBeNull();
  expect(companyName("ExtRNA, Inc.")).toBe("ExtRNA");
  expect(companyName("RENOVERSE AI, CORP")).toBe("Renoverse AI");
  expect(companyName("Change Agents Corporation.")).toBe("Change Agents");
  expect(companyName("Animas Corporation/DE")).toBe("Animas");
  expect(fromFormD(parseFormD(formD({ state: "BRITISH COLUMBIA, CANADA" }))!, hit(), now)).toMatchObject({ country: "Canada", region: "north-america" });
  const safe = fromFormD(parseFormD(formD({ securities: "<isOtherType>true</isOtherType><descriptionOfOtherType>SAFE</descriptionOfOtherType>" }))!, hit(), now);
  expect(safe.quote).toContain("$4,250,000 sold on SAFEs of");
});

test("a run reads each filing once, skips funds without downloading them, and survives a failed download", async () => {
  const hits = [
    hit(),
    hit({ accession: "0000000002-26-000001", cik: "2", name: "Smart Society Ventures Fund LLC", items: ["3C"] }),
    hit({ accession: "0000000003-26-000001", cik: "3", name: "Campground Co", items: [] }),
    hit({ accession: "0000000004-26-000001", cik: "4", name: "Flaky Inc", items: [] }),
  ];
  const downloaded: string[] = [];
  let flaky = true;
  const providers: SecProviders = {
    search: async (_from, _to, offset) => ({ hits: offset === 0 ? hits : [], total: hits.length }),
    async filing(h) {
      downloaded.push(h.cik);
      if (h.cik === "4" && flaky) throw new Error("HTTP 503");
      return h.cik === "3" ? formD({ name: "Campground Co", industry: "Lodging and Conventions" }) : h.cik === "4" ? formD({ name: "Flaky Inc" }) : formD();
    },
  };
  const store = new RadarStore(":memory:");
  const first = await runSec(providers, store, { now });
  expect(first).toMatchObject({ listed: 4, skipped: 0, read: 2, dropped: { "fund exemption": 1, "industry not kept (Lodging and Conventions)": 1 } });
  expect(first.fresh.map((c) => c.company)).toEqual(["Kiln Labs"]);
  expect(first.failures).toHaveLength(1);
  expect(downloaded).toEqual(["0002168463", "3", "4"]);

  // The failed download is retried; everything else is skipped.
  flaky = false;
  const second = await runSec(providers, store, { now });
  expect(second).toMatchObject({ listed: 4, skipped: 3, read: 1 });
  expect(second.fresh.map((c) => c.company)).toEqual(["Flaky"]);
  expect(store.all()).toHaveLength(2);
  store.close();
});

test("a filing adds its amount to a company the news already found, without reporting it as new", async () => {
  const store = new RadarStore(":memory:");
  store.record({
    company: "Kiln Labs", key: "kiln", whatItDoes: "Tools for potters", stage: "seed", amount: "$4 million", amountUsdMn: 4, investors: ["Fixture Ventures"], founders: ["Asha Rao", "Ravi Menon", "Dev Patel"],
    sector: "software-ai", announcedOn: null, city: null, country: "United States", region: "north-america", website: null, quote: "Kiln Labs raised $4 million in a seed round",
    sourceUrl: "https://news.example.com/kiln", sourceTitle: "Kiln Labs raises $4 million", publishedDate: "2026-12-01T00:00:00.000Z", sources: [{ kind: "news", url: "https://news.example.com/kiln", title: "Kiln Labs raises $4 million", seenAt: "2026-12-01" }],
  }, now);
  const result = await runSec({ search: async () => ({ hits: [hit()], total: 1 }), filing: async () => formD() }, store, { now });
  expect(result.fresh).toEqual([]);
  expect(result.updated).toHaveLength(1);
  // The news keeps the stage and description; the filing supplies the exact amount and the city.
  expect(store.get("kiln")).toMatchObject({ stage: "seed", whatItDoes: "Tools for potters", amount: "$4,250,000", amountUsdMn: 4.25, city: "Somerville", founders: ["Asha Rao", "Ravi Menon", "Dev Patel"], sourceUrl: "https://news.example.com/kiln" });
  expect(store.get("kiln")!.sources.map((s) => s.kind)).toEqual(["news", "filing"]);
  store.close();
});
