import { describe, expect, test } from "bun:test";
import { contactText, decodeCfEmail, emailsInPage, findContacts, founderOf, nameParts } from "../src/contact.ts";
import { parseContact, pickCompany, reply } from "../src/daily/command.ts";
import type { Report } from "../src/daily/report.ts";

describe("reading addresses from pages", () => {
  test("finds mailto, plain, spelled-out and Cloudflare-hidden addresses", () => {
    // "a@b.co" hidden with key 0x42.
    const hidden = "42" + [..."asha@acme.dev"].map((ch) => (ch.charCodeAt(0) ^ 0x42).toString(16).padStart(2, "0")).join("");
    expect(decodeCfEmail(hidden)).toBe("asha@acme.dev");
    const html = `<a href="mailto:Hello@Acme.dev?subject=hi">mail</a> jobs@acme.dev, <span data-cfemail="${hidden}">[email protected]</span> raj [at] acme [dot] dev logo@2x.png`;
    expect(emailsInPage(html).sort()).toEqual(["asha@acme.dev", "hello@acme.dev", "jobs@acme.dev", "raj@acme.dev"]);
    expect(emailsInPage(`{"html":"\\u003einfo@acme.dev\\u003c/a"}`)).toEqual(["info@acme.dev"]);
  });

  test("tells a founder's address by its name", () => {
    expect(nameParts("Dr. Anne-Marie Haaparanta")).toEqual({ first: "anne-marie", last: "haaparanta" });
    expect(founderOf("max@acme.dev", ["Max Spero", "Bradley Emi"])).toBe("Max Spero");
    expect(founderOf("bemi@acme.dev", ["Max Spero", "Bradley Emi"])).toBe("Bradley Emi");
    expect(founderOf("hello@acme.dev", ["Max Spero"])).toBeNull();
  });
});

describe("finding a company's contacts", () => {
  const site = (pages: Record<string, string>) => async (url: string) => (pages[url] !== undefined ? { url, html: pages[url]! } : null);

  test("keeps only the company's own addresses, founders first, and follows the home page's links", async () => {
    const found = await findContacts(
      { company: "Acme", website: "https://www.acme.dev/", founders: ["Max Spero", "Bradley Emi"] },
      site({
        "https://acme.dev/": `<a href="/reach-us">Contact</a> <a href="mailto:privacy@gmail.com">x</a>`,
        "https://acme.dev/reach-us": `careers@acme.dev hello@acme.dev max.spero@acme.dev noreply@acme.dev someone@example.com`,
      }),
      async () => true,
    );
    expect(found.emails.map((e) => [e.address, e.kind])).toEqual([["max.spero@acme.dev", "founder"], ["careers@acme.dev", "careers"], ["hello@acme.dev", "general"]]);
    // The other founder gets the same pattern, marked as a guess.
    expect(found.guesses).toEqual([{ address: "bradley.emi@acme.dev", founder: "Bradley Emi", basis: "same format as max.spero@acme.dev" }]);
    expect(found.emails[0]!.source).toBe("https://acme.dev/reach-us");
  });

  test("learns the address format from a staff member's address", async () => {
    const found = await findContacts({ company: "Acme", website: "https://acme.dev", founders: ["Pravin Kini"] },
      site({ "https://acme.dev/": "sudipta.mondal@acme.dev grievance.officer@acme.dev info@acme.dev" }), async () => true);
    expect(found.emails.map((e) => [e.address, e.kind])).toEqual([["sudipta.mondal@acme.dev", "person"], ["grievance.officer@acme.dev", "general"], ["info@acme.dev", "general"]]);
    expect(found.guesses.map((g) => g.address)).toEqual(["pravin.kini@acme.dev"]);
  });

  test("guesses firstname@ only when the domain takes mail, and never without a website", async () => {
    const quiet = site({ "https://acme.dev/": "<p>Welcome</p>" });
    expect((await findContacts({ company: "Acme", website: "https://acme.dev", founders: ["Max Spero"] }, quiet, async () => true)).guesses.map((g) => g.address)).toEqual(["max@acme.dev"]);
    expect((await findContacts({ company: "Acme", website: "https://acme.dev", founders: ["Max Spero"] }, quiet, async () => false)).guesses).toEqual([]);
    const none = await findContacts({ company: "Acme", website: null, founders: ["Max Spero"] }, quiet, async () => true);
    expect(contactText(none)).toContain("No website known yet");
  });
});

describe("chat", () => {
  const funded = [
    { company: "Pangram", website: "https://pangram.com/", founders: ["Max Spero"], region: "north-america" },
    { company: "Askel Healthcare", website: null, founders: [], region: "europe" },
  ];
  const load = (ask: { regions: string[] }) => ({ funded: funded.filter((c) => !ask.regions.length || ask.regions.includes(c.region)), leads: [], regions: ask.regions, fundedDays: 30, leadHours: 72, generatedAt: "" }) as unknown as Report;

  test("reads which company is meant", () => {
    expect(parseContact("contact 2")).toEqual({ pick: 2, name: null, regions: [] });
    expect(parseContact("Contact 1 europe")).toEqual({ pick: 1, name: null, regions: ["europe"] });
    expect(parseContact("email pangram?")).toEqual({ pick: null, name: "pangram", regions: [] });
    expect(parseContact("funded")).toBeNull();
    expect(pickCompany({ pick: null, name: "askel", regions: [] }, load({ regions: [] }))?.company).toBe("Askel Healthcare");
    expect(pickCompany({ pick: 1, name: null, regions: ["europe"] }, load({ regions: ["europe"] }))?.company).toBe("Askel Healthcare");
  });

  test("replies with stored contacts, or says what is missing", () => {
    const stored = { company: "Pangram", website: "https://pangram.com/", founders: ["Max Spero"], emails: [{ address: "max@pangram.com", kind: "founder" as const, source: "https://pangram.com/about", founder: "Max Spero" }], guesses: [], pagesRead: 3, checkedAt: "" };
    const [text] = reply("contact 1", load, (c) => (c.company === "Pangram" ? stored : null));
    expect(text).toContain("max@pangram.com (Max Spero, founder) — from https://pangram.com/about");
    expect(reply("contact 9", load)[0]).toContain("no number 9");
    expect(reply("contact askel", load)[0]).toContain("hasn't been checked");
  });
});
