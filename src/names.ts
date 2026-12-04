// Matching company and people names in free text.
import { companyKey } from "./radar/contracts.ts";

const GENERIC = /(?:[\s.]+(?:ai|labs?|technologies|tech|capital|pvt|private|ltd|limited|inc|com))+$/i;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const coreName = (company: string) => company.trim().replace(GENERIC, "").trim() || company.trim();
/** The company's name without generic endings, as lowercase letters and digits: "Karta AI" → "karta". */
export const coreKey = (company: string) => companyKey(coreName(company)) || companyKey(company);

/** "Karta AI" → /\bkarta\b/i, so "hiring at Karta" still counts as naming the company. */
export function nameRegex(company: string) {
  return new RegExp(`(?<![a-z0-9])${escape(coreName(company)).replace(/\s+/g, "\\s+")}(?![a-z0-9])`, "i");
}

const COMMON_WORDS = new Set(("alpha apex arrow atlas atom aura beacon bloom bolt bridge bright canvas circle clear cloud coral craft crest delta ember "
  + "falcon flare forge fusion galaxy garden globe harbor harbour harvest haven horizon impact jungle karma kernel ladder lantern legend "
  + "matrix meadow mirror mosaic motion native nectar nimbus orbit origin pebble pillar pixel planet pocket prism pulse quest radar ripple "
  + "rocket saffron sample signal silver simple slice smart spark sphere spring square stride summit switch temple thrive ticket vector "
  + "velocity vertex vision voyage wonder zenith").split(" "));

/** Short names and everyday words turn up in unrelated posts, so they need a second sign. */
export function isAmbiguousName(company: string) {
  const core = coreKey(company);
  return core.length < 6 || COMMON_WORDS.has(core);
}

const personTokens = (name: string) =>
  name.toLowerCase().replace(/\(.*?\)/g, " ").split(/[^\p{L}]+/u).filter((token) => token.length > 1 && !/^(?:ca|dr|mr|mrs|ms|er|prof|cfa|mba|phd)$/.test(token));

/** "CA Nitant Desai" is the founder "Nitant Desai". A lone first name never matches. */
export function isFounder(author: string | null, founders: string[] | null | undefined) {
  const a = personTokens(author ?? "");
  if (a.length < 2) return false;
  return (founders ?? []).some((founder) => {
    const f = personTokens(founder);
    if (f.length < 2) return false;
    const [small, large] = f.length <= a.length ? [f, a] : [a, f];
    return small.every((token) => large.includes(token));
  });
}
