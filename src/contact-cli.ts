// How to reach a funded company: `bun run contact <number|name> [--live]`
// The number is the company's place in the funded list (`bun run daily --stored`). Uses what the
// daily run stored; --live reads the company's site now. Read-only: it never contacts anyone.
import { companyKey } from "./radar/contracts.ts";
import { contactText, fetchPage, findContacts, hasMail } from "./contact.ts";
import { parseContact, pickCompany } from "./daily/command.ts";
import { openStores } from "./daily/pipeline.ts";
import { buildReport } from "./daily/report.ts";

const args = process.argv.slice(2);
const what = args.filter((a) => !a.startsWith("--")).join(" ").trim();
const ask = what ? parseContact(`contact ${what}`) : null;
if (!ask) {
  console.error("Usage: bun run contact <number|name> [--live]");
  process.exit(1);
}
const stores = openStores();
try {
  const report = buildReport(stores, { regions: ask.regions });
  const company = pickCompany(ask, report);
  if (!company) {
    console.error(`Not in the funded list of the last ${report.fundedDays} days: ${what}`);
    process.exit(1);
  }
  let found = stores.contacts.get(companyKey(company.company));
  if (args.includes("--live") || !found) {
    found = await findContacts(company, fetchPage, hasMail);
    stores.contacts.save(companyKey(company.company), found);
  }
  console.log(contactText(found));
} finally {
  stores.close();
}
