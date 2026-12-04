// Working out which part of the world a free-text place is in: a profile's location, or a place a post names.
import { regionOf, type Region } from "./radar/contracts.ts";

const CITIES: [Region, RegExp][] = [
  ["india", /\b(?:bangalore|bengaluru|blr|mumbai|bombay|delhi|ncr|gurgaon|gurugram|noida|hyderabad|pune|chennai|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh)\b/i],
  ["north-america", /\b(?:san francisco|sf|bay area|silicon valley|palo alto|mountain view|new york|nyc|brooklyn|boston|seattle|austin|los angeles|la|chicago|miami|denver|atlanta|washington,? dc|toronto|vancouver|montreal|waterloo)\b/i],
  ["europe", /\b(?:london|berlin|munich|paris|amsterdam|stockholm|copenhagen|helsinki|oslo|dublin|lisbon|madrid|barcelona|zurich|z[uü]rich|vienna|warsaw|tallinn|milan|brussels|prague|edinburgh|manchester|cambridge, uk)\b/i],
  ["asia", /\b(?:singapore|tokyo|seoul|jakarta|bangkok|manila|kuala lumpur|ho chi minh|hanoi|shenzhen|shanghai|beijing|hong kong|taipei|dhaka|karachi|lahore|colombo)\b/i],
  ["middle-east", /\b(?:dubai|abu dhabi|riyadh|jeddah|doha|tel aviv|cairo|amman|istanbul)\b/i],
  ["africa", /\b(?:lagos|nairobi|cape town|johannesburg|accra|kigali|kampala|addis ababa|dakar|casablanca)\b/i],
  ["latin-america", /\b(?:s[aã]o paulo|mexico city|cdmx|buenos aires|bogot[aá]|santiago|lima|medell[ií]n|montevideo|rio de janeiro)\b/i],
  ["oceania", /\b(?:sydney|melbourne|brisbane|perth|auckland|wellington)\b/i],
];
const US_STATE = /,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;

/** The region a place is in, from a country name, a well-known city or a US state. "unknown" when it cannot be told. */
export function regionOfPlace(place: string | null | undefined): Region {
  const text = (place ?? "").trim();
  if (!text) return "unknown";
  for (const part of text.split(/[,|/·•]/).map((p) => p.trim())) {
    const region = regionOf(part);
    if (region !== "unknown") return region;
  }
  if (US_STATE.test(text)) return "north-america";
  return CITIES.find(([, pattern]) => pattern.test(text))?.[0] ?? "unknown";
}

const REMOTE = /\b(?:remote(?:-first| first)?|work from anywhere|wfh|fully distributed|anywhere in the world)\b/i;
const STATED = /(?:📍|\blocation\s*[:\-–]|\bbased in\b|\bin[- ]office in\b|\bon-?site in\b|\boffice in\b)\s*([^\n.!|;(]{2,60})/i;

/**
 * Where a hiring post says the job is. The post's own words win ("📍 Berlin", "based in NYC"); a city it
 * merely mentions is used next; the poster's profile location is the fallback.
 */
export function placeOfPost(text: string, profileLocation: string | null | undefined) {
  const remote = REMOTE.test(text);
  const stated = STATED.exec(text)?.[1]?.replace(/\s+/g, " ").trim().replace(/[,\s]+$/, "") ?? null;
  const mentioned = stated ? null : CITIES.map(([, pattern]) => pattern.exec(text)?.[0]).find(Boolean) ?? null;
  const place = stated ?? mentioned ?? (profileLocation?.trim() || null);
  // A place the post names decides the region even when it cannot be placed: the profile may be somewhere else entirely.
  const region = regionOfPlace(stated ?? mentioned ?? profileLocation);
  return { place: place ? place.replace(/\b\w/, (c) => c.toUpperCase()) : null, region, remote };
}
