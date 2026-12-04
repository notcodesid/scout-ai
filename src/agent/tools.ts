// The tools Scout's chat agent can call. Each reads Scout's own data (or a funded company's own
// site, for contacts) and returns plain JSON for the model. None of them sends anything to anyone.
import { contactText, findContacts, type Contacts, type FetchPage, type HasMail } from "../contact.ts";
import { companyKey, REGIONS, STAGES, SECTORS, type Region } from "../radar/contracts.ts";
import type { Stores } from "../daily/pipeline.ts";
import type { Funded } from "../daily/report.ts";

export type ToolDeps = {
  stores: Pick<Stores, "radar" | "contacts">;
  /** Reads a company's pages when its contacts were never looked up. */
  live?: { page: FetchPage; hasMail: HasMail };
  now?: () => Date;
};

/** Function definitions in the OpenAI tool format. */
export const TOOL_DEFINITIONS = [
  {
    type: "function" as const,
    function: {
      name: "search_funded",
      description: "Search startups that recently raised money. Returns the newest first. Use it for any question about who got funded.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for in the company name, what it does, its sector, city, country, founders or investors, e.g. \"AI\", \"fintech\", \"Berlin\", \"a16z\". Leave out to list all." },
          regions: { type: "array", items: { type: "string", enum: [...REGIONS] }, description: "Parts of the world to keep." },
          stages: { type: "array", items: { type: "string", enum: [...STAGES] }, description: "Funding stages to keep." },
          sectors: { type: "array", items: { type: "string", enum: [...SECTORS] } },
          days: { type: "number", description: "Only rounds announced in this many past days. Default 30." },
          min_usd_millions: { type: "number" },
          max_usd_millions: { type: "number" },
          limit: { type: "number", description: "At most this many results. Default 8, at most 20." },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "company_details",
      description: "Everything Scout knows about one funded company: round, founders, investors, website, the article or filing it came from, and any emails already found.",
      parameters: { type: "object", properties: { company: { type: "string", description: "The company name, as search_funded gave it." } }, required: ["company"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_contacts",
      description: "How to reach a funded company: emails published on its own website (with the page each came from), and a founder's likely address marked as a guess. Reads the site if it was not checked yet.",
      parameters: {
        type: "object",
        properties: { company: { type: "string" }, refresh: { type: "boolean", description: "Read the site again even if it was checked before." } },
        required: ["company"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "remember_about_user",
      description: "Save what the user said about themselves that helps later: their role, skills, years of experience, what job they want, where, links. Replaces the saved note, so pass the full updated note.",
      parameters: { type: "object", properties: { note: { type: "string", description: "A short note in the third person, under 600 characters." } }, required: ["note"] },
    },
  },
];

const day = (iso: string | null | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? iso.slice(0, 10) : null);
const when = (c: Funded) => Date.parse(c.announcedOn ?? c.publishedDate ?? c.firstSeen) || 0;

function brief(c: Funded) {
  return {
    company: c.company,
    stage: c.stage,
    amount: c.amount,
    place: [c.city, c.country].filter(Boolean).join(", ") || null,
    whatItDoes: c.whatItDoes,
    announced: day(c.announcedOn ?? c.publishedDate ?? c.firstSeen),
    hasWebsite: !!c.website,
  };
}

/** Finds a company by name: exact, then by the start of the name. */
export function findCompany(all: Funded[], name: string) {
  const wanted = companyKey(name);
  if (!wanted) return null;
  return all.find((c) => companyKey(c.company) === wanted)
    ?? all.find((c) => companyKey(c.company).startsWith(wanted) || wanted.startsWith(companyKey(c.company)))
    ?? null;
}

const asList = <T extends string>(value: unknown, allowed: readonly T[]) =>
  (Array.isArray(value) ? value : []).map(String).filter((v): v is T => (allowed as readonly string[]).includes(v));

/** Runs one tool call. The saved note about the user goes through `remember`. Errors come back as JSON, not throws. */
export async function runTool(name: string, args: Record<string, unknown>, deps: ToolDeps, remember: (note: string) => void): Promise<unknown> {
  const now = (deps.now ?? (() => new Date()))();
  const all = deps.stores.radar.all() as Funded[];
  switch (name) {
    case "search_funded": {
      const days = Math.min(Math.max(Number(args.days) || 30, 1), 365);
      const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 20);
      const regions = asList<Region>(args.regions, REGIONS);
      const stages = asList(args.stages, STAGES);
      const sectors = asList(args.sectors, SECTORS);
      const words = String(args.query ?? "").toLowerCase().split(/[^\p{L}\p{N}.+-]+/u).filter((w) => w.length > 1);
      const min = Number(args.min_usd_millions);
      const max = Number(args.max_usd_millions);
      const matches = all
        .filter((c) => now.getTime() - when(c) <= days * 86_400_000)
        .filter((c) => !regions.length || regions.includes((c.region ?? "unknown") as Region))
        .filter((c) => !stages.length || stages.includes(c.stage))
        .filter((c) => !sectors.length || sectors.includes(c.sector))
        .filter((c) => !Number.isFinite(min) || (c.amountUsdMn ?? -1) >= min)
        .filter((c) => !Number.isFinite(max) || (c.amountUsdMn ?? Infinity) <= max)
        .filter((c) => {
          if (!words.length) return true;
          const hay = [c.company, c.whatItDoes, c.sector, c.city, c.country, c.region, ...(c.founders ?? []), ...(c.investors ?? [])].join(" ").toLowerCase();
          return words.every((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(hay));
        })
        .sort((a, b) => when(b) - when(a));
      return { total: matches.length, shown: Math.min(limit, matches.length), days, results: matches.slice(0, limit).map(brief) };
    }
    case "company_details": {
      const c = findCompany(all, String(args.company ?? ""));
      if (!c) return { error: `No funded company called "${args.company}" in Scout's data.` };
      const contacts = deps.stores.contacts.get(companyKey(c.company));
      return {
        ...brief(c),
        founders: c.founders,
        investors: c.investors,
        sector: c.sector,
        website: c.website,
        source: c.sourceUrl,
        sources: (c.sources ?? []).map((s) => ({ kind: s.kind, url: s.url })),
        contactsChecked: !!contacts,
      };
    }
    case "find_contacts": {
      const c = findCompany(all, String(args.company ?? ""));
      if (!c) return { error: `No funded company called "${args.company}" in Scout's data.` };
      let found: Contacts | null = deps.stores.contacts.get(companyKey(c.company));
      if ((!found || args.refresh === true || found.website !== c.website) && deps.live && c.website) {
        found = await findContacts(c, deps.live.page, deps.live.hasMail, now);
        deps.stores.contacts.save(companyKey(c.company), found);
      }
      if (!found) return { company: c.company, website: c.website, founders: c.founders, emails: [], guesses: [], note: c.website ? "Site not checked yet." : "No website known, so no email could be looked up." };
      return { company: found.company, website: found.website, founders: found.founders, emails: found.emails, guesses: found.guesses, summary: contactText(found) };
    }
    case "remember_about_user": {
      const note = String(args.note ?? "").trim().slice(0, 600);
      remember(note);
      return { saved: true };
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}
