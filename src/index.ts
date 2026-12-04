// Scout's front end: a chat bot on iMessage and WhatsApp. Text "funded", "hiring" or "all", optionally with a place ("hiring europe"),
// or "contact 3" for how to reach a funded company, and it
// replies with what the daily run collected. It only reads the stored report: no searches, no
// model calls and no messages to anyone but the person who texted.
import { Spectrum } from "spectrum-ts";
import { imessage } from "@spectrum-ts/imessage";
import { whatsappBusiness } from "@spectrum-ts/whatsapp-business";
import { reply, type Ask } from "./daily/command.ts";
import { openStores } from "./daily/pipeline.ts";
import { buildReport, type Funded } from "./daily/report.ts";
import { companyKey } from "./radar/contracts.ts";

const { WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET } = process.env;
// WhatsApp joins only when its Meta credentials are set; iMessage always runs.
const whatsapp = WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID
  ? [whatsappBusiness.config({ accessToken: WHATSAPP_ACCESS_TOKEN, phoneNumberId: WHATSAPP_PHONE_NUMBER_ID, ...(WHATSAPP_APP_SECRET ? { appSecret: WHATSAPP_APP_SECRET } : {}) })]
  : [];

const app = await Spectrum({
  projectId: process.env.PROJECT_ID!,
  projectSecret: process.env.PROJECT_SECRET!,
  providers: [imessage.config(), ...whatsapp],
});

const started = Date.now();
const seen = new Set<string>();
const toldGroup = new Set<string>();
console.log(`scout listening on iMessage${whatsapp.length ? " and WhatsApp" : ""}`);

/** The words of a text message, or of a reply to one. Anything else (files, voice) has none. */
const spoken = (content: { type: string; text?: string; content?: { type: string; text?: string } }) =>
  (content.type === "text" ? content.text : content.type === "reply" && content.content?.type === "text" ? content.content.text : undefined)?.trim() || null;

const load = (ask: Ask) => {
  const stores = openStores();
  try {
    return buildReport(stores, { regions: ask.regions, remote: ask.remote });
  } finally {
    stores.close();
  }
};

const contactsOf = (company: Funded) => {
  const stores = openStores();
  try {
    return stores.contacts.get(companyKey(company.company));
  } finally {
    stores.close();
  }
};

for await (const [space, message] of app.messages) {
  if (message.direction === "outbound") continue;
  // Messages from before this process started were answered by an earlier one.
  if (message.timestamp.getTime() < started - 15_000 || seen.has(message.id)) continue;
  seen.add(message.id);
  if (message.platform === "imessage" && imessage(space).type === "group") {
    if (!toldGroup.has(space.id)) {
      toldGroup.add(space.id);
      await space.send("Text me directly.");
    }
    continue;
  }
  const text = spoken(message.content);
  if (!text) continue;
  void space.responding(async () => {
    for (const part of reply(text, load, contactsOf)) await space.send(part);
    console.log(`out ${message.platform}`);
  }).catch((error: unknown) => {
    console.log(`turn failed ${error instanceof Error ? error.name : "Error"}`);
  });
}
