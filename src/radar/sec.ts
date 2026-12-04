// US funding rounds from the source: SEC Form D filings. A company raising money privately in the
// US files one within 15 days of its first sale. The filing is structured, so no model reads it.
// Free and keyless; the SEC asks every automated client to name a contact (SEC_CONTACT_EMAIL).
import { amountUsdMn, companyKey, regionOf, type FundedCompany, type Sector } from "./contracts.ts";
import type { RadarStore } from "./radar.ts";

/** One search hit: enough to decide whether the filing is worth reading. */
export type FilingHit = { accession: string; cik: string; name: string; filedOn: string; items: string[] };

export interface SecProviders {
  /** Form D filings filed between two dates (inclusive), one page of up to 100, newest first. */
  search(from: string, to: string, offset: number): Promise<{ hits: FilingHit[]; total: number }>;
  /** The filing's XML. */
  filing(hit: FilingHit): Promise<string>;
}

export type FormD = {
  issuer: string;
  entityType: string;
  yearIncorporated: number | null;
  city: string | null;
  /** A US state, or a country for issuers outside the US. */
  stateOrCountry: string | null;
  industry: string;
  amendment: boolean;
  firstSale: string | null;
  /** How the money came in. Young startups often raise on a SAFE or a convertible note before any priced round. */
  instrument: "equity" | "safe" | "convertible" | "debt" | "other";
  /** Dollars. null when the filing says "Indefinite". */
  offered: number | null;
  sold: number | null;
  people: { name: string; roles: string[] }[];
  pooledFund: boolean;
};

const one = (xml: string, tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1]?.replace(/&amp;/g, "&") ?? null;
const block = (xml: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? "";
const dollars = (value: string | null) => (value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : null);
const titleCase = (value: string) => value.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());

function instrumentOf(xml: string): FormD["instrument"] {
  const is = (type: string) => one(xml, `is${type}Type`) === "true";
  const described = one(xml, "descriptionOfOtherType") ?? "";
  if (/\bsafes?\b|simple agreements? for future equity/i.test(described)) return "safe";
  if (is("Equity")) return "equity";
  // A right to shares later (alone or with a note) is a convertible round; a bare note is a loan.
  if (is("OptionToAcquire") || is("SecurityToBeAcquired") || /convertible/i.test(described)) return "convertible";
  return is("Debt") ? "debt" : "other";
}

/** Reads the fields Scout uses out of a Form D. Returns null when the XML is not a Form D. */
export function parseFormD(xml: string): FormD | null {
  const issuerBlock = block(xml, "primaryIssuer");
  const issuer = one(issuerBlock, "entityName");
  if (!issuer || !/<submissionType>D(?:\/A)?<\/submissionType>/.test(xml)) return null;
  const year = Number(one(block(issuerBlock, "yearOfInc"), "value"));
  const people = [...xml.matchAll(/<relatedPersonInfo>([\s\S]*?)<\/relatedPersonInfo>/g)].map(([, person]) => ({
    name: [one(person!, "firstName"), one(person!, "middleName"), one(person!, "lastName")].filter((part) => part && part !== "-" && !/^n\/?a$/i.test(part)).join(" "),
    roles: [...person!.matchAll(/<relationship>([^<]+)<\/relationship>/g)].map((m) => m[1]!),
  })).filter((person) => person.name);
  return {
    issuer,
    entityType: one(issuerBlock, "entityType") ?? "",
    yearIncorporated: Number.isInteger(year) && year > 1800 ? year : null,
    city: one(block(issuerBlock, "issuerAddress"), "city"),
    stateOrCountry: one(block(issuerBlock, "issuerAddress"), "stateOrCountryDescription"),
    industry: one(xml, "industryGroupType") ?? "",
    amendment: /<submissionType>D\/A<\/submissionType>/.test(xml) || one(xml, "isAmendment") === "true",
    firstSale: one(block(xml, "dateOfFirstSale"), "value"),
    instrument: instrumentOf(xml),
    offered: dollars(one(xml, "totalOfferingAmount")),
    sold: dollars(one(xml, "totalAmountSold")),
    people,
    pooledFund: one(xml, "isPooledInvestmentFundType") === "true" || /<investmentFundInfo>/.test(xml),
  };
}

export const SEC_LIMITS = { minUsd: 250_000, maxUsd: 25_000_000, maxAgeYears: 8, maxSaleAgeDays: 120, pageSize: 100, maxFilings: 1500 };

const US_STATES = new Set(("alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|"
  + "maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|"
  + "pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|district of columbia|puerto rico").split("|"));

/** Industries a venture-backed startup files under, mapped to Scout's sectors. Anything else is not kept. */
const INDUSTRIES: Record<string, Sector> = {
  "Computers": "software-ai", "Other Technology": "software-ai", "Telecommunications": "software-ai",
  "Biotechnology": "healthcare-biotech", "Pharmaceuticals": "healthcare-biotech", "Other Health Care": "healthcare-biotech",
  "Energy Conservation": "climate-energy", "Environmental Services": "climate-energy", "Other Energy": "climate-energy",
  "Manufacturing": "deeptech-hardware", "Business Services": "other", "Other": "other", "Retailing": "consumer-brand",
};
const NOT_A_COMPANY = /\bfund\b|\bL\.?P\.?$|\bLLLP\b|\bseries [0-9a-z-]+\b|\bSPV\b|\bholdings?\b|\bpartners\b|\binvestors?\b|\bopportunit|\btrust\b|\bREIT\b|\bproperties\b|\breal estate\b|\bcapital\b|\ba series of\b|\bfeeder\b|\bco-?invest/i;

/** A search hit that cannot be a startup: funds claim an Investment Company Act exemption (item 3C). */
export const skipHit = (hit: FilingHit) => (hit.items.some((item) => item.startsWith("3C")) ? "fund exemption" : NOT_A_COMPANY.test(hit.name) ? "name of a fund or holding vehicle" : null);

/** Why a filing is not an early startup round, or null when it is. */
export function rejectFormD(form: FormD, filedOn: string, limits = SEC_LIMITS): string | null {
  if (form.amendment) return "amendment to an earlier filing";
  if (form.pooledFund || NOT_A_COMPANY.test(form.issuer)) return "fund or holding vehicle";
  if (form.entityType !== "Corporation") return `not a corporation (${form.entityType || "type not stated"})`;
  if (!(form.industry in INDUSTRIES)) return `industry not kept (${form.industry || "not stated"})`;
  if (form.instrument === "debt" || form.instrument === "other") return form.instrument === "debt" ? "a loan, not an investment round" : "kind of security not recognised";
  if (form.sold === null || form.sold < limits.minUsd) return "amount sold too small or not stated";
  if (form.sold > limits.maxUsd) return "amount too large for an early round";
  const filed = Number(filedOn.slice(0, 4));
  if (form.yearIncorporated !== null && filed - form.yearIncorporated > limits.maxAgeYears) return "company too old for an early round";
  // A first sale long before the filing is an old round filed late, not news.
  const sale = Date.parse(form.firstSale ?? "");
  if (Number.isFinite(sale) && Date.parse(filedOn) - sale > limits.maxSaleAgeDays * 86_400_000) return "round started long before the filing";
  return null;
}

const SUFFIX = /,?\s+(?:inc\.?|incorporated|corp\.?|corporation\.?|co\.?|company|ltd\.?|limited|pbc|p\.b\.c\.)$/i;
/** "ExtRNA, Inc." → "ExtRNA". All-capital names are put in title case. */
export const companyName = (issuer: string) => {
  // EDGAR sometimes appends the state of incorporation: "Animas Corporation/DE".
  const name = issuer.trim().replace(/\s*\/[A-Z]{2,3}\/?$/, "").replace(SUFFIX, "").replace(SUFFIX, "").trim();
  return /[a-z]/.test(name) ? name : titleCase(name).replace(/\b(?:Ai|Ev|Usa|Us|Io|Xr|Vr|Ar|Hq)\b/g, (word) => word.toUpperCase());
};

/** The filing as a funded company. The stage is unknown: a Form D never says "seed" or "Series A". */
export function fromFormD(form: FormD, hit: FilingHit, now: Date): FundedCompany {
  const company = companyName(form.issuer);
  const url = `https://www.sec.gov/Archives/edgar/data/${Number(hit.cik)}/${hit.accession.replace(/-/g, "")}/`;
  // Canadian issuers are listed by province: "BRITISH COLUMBIA, CANADA".
  const stated = form.stateOrCountry ? titleCase(form.stateOrCountry) : null;
  const place = stated && /,\s*canada$/i.test(stated) ? "Canada" : stated;
  const inUS = !!place && US_STATES.has(place.toLowerCase());
  const amount = `$${form.sold!.toLocaleString("en-US")}`;
  // Executive officers come first: at a young company they are usually the founders. Outside directors are investors.
  const executives = form.people.filter((p) => p.roles.includes("Executive Officer")).map((p) => titleCaseIfShouting(p.name));
  return {
    company, key: companyKey(company), whatItDoes: null, stage: "unknown", amount, amountUsdMn: amountUsdMn(amount), investors: [],
    founders: executives.slice(0, 6), sector: INDUSTRIES[form.industry] ?? "other", announcedOn: form.firstSale && /^\d{4}-\d\d-\d\d$/.test(form.firstSale) ? form.firstSale : null,
    city: form.city ? titleCase(form.city) : null, country: inUS ? "United States" : place, region: inUS ? "north-america" : regionOf(place), website: null,
    quote: `Form D filed ${hit.filedOn}: ${amount} sold${form.instrument === "safe" ? " on SAFEs" : form.instrument === "convertible" ? " in convertible securities" : ""} of ${form.offered === null ? "an indefinite amount" : `$${form.offered.toLocaleString("en-US")}`} offered; industry ${form.industry}.`,
    sourceUrl: url, sourceTitle: `SEC Form D: ${form.issuer}`, publishedDate: `${hit.filedOn}T00:00:00.000Z`,
    sources: [{ kind: "filing", url, title: `SEC Form D: ${form.issuer}`, seenAt: now.toISOString() }],
  };
}
const titleCaseIfShouting = (name: string) => (/[a-z]/.test(name) ? name : titleCase(name));

export type SecResult = {
  /** Filings the search listed, and what happened to each. */
  listed: number;
  skipped: number;
  read: number;
  kept: FundedCompany[];
  fresh: FundedCompany[];
  updated: FundedCompany[];
  dropped: Record<string, number>;
  failures: string[];
};

/** Reads recent Form D filings and stores the ones that look like early startup rounds. */
export async function runSec(providers: SecProviders, store: RadarStore, options: { days?: number; now?: Date; maxFilings?: number } = {}): Promise<SecResult> {
  const now = options.now ?? new Date();
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const from = day(new Date(now.getTime() - (options.days ?? 3) * 86_400_000));
  const result: SecResult = { listed: 0, skipped: 0, read: 0, kept: [], fresh: [], updated: [], dropped: {}, failures: [] };
  const drop = (reason: string) => (result.dropped[reason] = (result.dropped[reason] ?? 0) + 1);
  const hits: FilingHit[] = [];
  const cap = options.maxFilings ?? SEC_LIMITS.maxFilings;
  try {
    for (let offset = 0; offset < cap; offset += SEC_LIMITS.pageSize) {
      const page = await providers.search(from, day(now), offset);
      hits.push(...page.hits);
      if (offset + SEC_LIMITS.pageSize >= page.total || !page.hits.length) break;
    }
  } catch (error) {
    result.failures.push(`search: ${(error as Error).message.slice(0, 120)}`);
  }
  result.listed = hits.length;
  for (const hit of hits) {
    const url = `sec:${hit.accession}`;
    if (store.processed(url)) {
      result.skipped++;
      continue;
    }
    const early = skipHit(hit);
    if (early) {
      drop(early);
      store.markProcessed(url, now);
      continue;
    }
    try {
      const form = parseFormD(await providers.filing(hit));
      result.read++;
      const reason = form ? rejectFormD(form, hit.filedOn) : "not a readable Form D";
      if (reason) drop(reason);
      else {
        const company = fromFormD(form!, hit, now);
        result.kept.push(company);
        const outcome = store.upsert(company, now);
        if (outcome.status === "new") result.fresh.push(company);
        else if (outcome.status === "updated") result.updated.push(outcome.company);
      }
      // Only a filing that was read is marked, so one that failed to download is retried next run.
      store.markProcessed(url, now);
    } catch (error) {
      result.failures.push(`${hit.name}: ${(error as Error).message.slice(0, 100)}`);
    }
  }
  return result;
}

/** The SEC's own endpoints. Requests are spaced out to stay well under its limit of ten a second. */
export function liveSecProviders(): SecProviders {
  const contact = process.env.SEC_CONTACT_EMAIL?.trim();
  if (!contact) throw new Error("SEC_CONTACT_EMAIL_REQUIRED");
  const headers = { "user-agent": `Scout ${contact}`, accept: "application/json, text/xml" };
  let last = 0;
  const get = async (url: string) => {
    await Bun.sleep(Math.max(0, last + 150 - Date.now()));
    last = Date.now();
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  };
  return {
    async search(from, to, offset) {
      const body = (await (await get(`https://efts.sec.gov/LATEST/search-index?forms=D&dateRange=custom&startdt=${from}&enddt=${to}&from=${offset}`)).json()) as {
        hits?: { total?: { value?: number }; hits?: { _source?: { adsh?: string; ciks?: string[]; display_names?: string[]; file_date?: string; items?: string[]; file_type?: string } }[] };
      };
      const hits = (body.hits?.hits ?? []).flatMap((hit): FilingHit[] => {
        const s = hit._source;
        // Amendments (D/A) are listed too; only first filings are read.
        if (!s?.adsh || !s.ciks?.[0] || !s.file_date || s.file_type !== "D") return [];
        return [{ accession: s.adsh, cik: s.ciks[0], name: (s.display_names?.[0] ?? "").replace(/\s*\(CIK \d+\)\s*$/, "").trim(), filedOn: s.file_date, items: s.items ?? [] }];
      });
      return { hits, total: body.hits?.total?.value ?? hits.length };
    },
    filing: async (hit) => (await get(`https://www.sec.gov/Archives/edgar/data/${Number(hit.cik)}/${hit.accession.replace(/-/g, "")}/primary_doc.xml`)).text(),
  };
}
