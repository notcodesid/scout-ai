// Scout's front end: a chat bot on iMessage and WhatsApp. With a model key it is a conversational agent (src/agent/) that
// answers questions about funded startups and how to reach them, and drafts cold emails. Without one, text "funded",
// "hiring" or "all", optionally with a place ("hiring europe"), or "contact 3" for how to reach a funded company, and it
// replies with what the daily run collected. Either way it never messages anyone but the person who texted.
import { Spectrum } from "spectrum-ts";
import { imessage } from "@spectrum-ts/imessage";
import { whatsappBusiness } from "@spectrum-ts/whatsapp-business";
import { reply, type Ask } from "./daily/command.ts";
import { openStores } from "./daily/pipeline.ts";
import { buildReport, type Funded } from "./daily/report.ts";
import { companyKey } from "./radar/contracts.ts";
import { ChatMemory, liveChatModel, runAgent, splitReply, typingPauseMs, type ChatModel } from "./agent/agent.ts";
import { fetchPage, hasMail } from "./contact.ts";

const { WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET } = process.env;
// WhatsApp joins only when its Meta credentials are set; iMessage always runs.
const whatsapp = WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID
  ? [whatsappBusiness.config({ accessToken: WHATSAPP_ACCESS_TOKEN, phoneNumberId: WHATSAPP_PHONE_NUMBER_ID, ...(WHATSAPP_APP_SECRET ? { appSecret: WHATSAPP_APP_SECRET } : {}) })]
  : [];

const app = await Spectrum({
  // Photon's dashboard names them SPECTRUM_PROJECT_ID / SPECTRUM_PROJECT_SECRET; both spellings work.
  projectId: (process.env.PROJECT_ID || process.env.SPECTRUM_PROJECT_ID)!,
  projectSecret: (process.env.PROJECT_SECRET || process.env.SPECTRUM_PROJECT_SECRET)!,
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

// The conversational agent when a model key is set; otherwise, or when the model fails, the fixed commands.
let model: ChatModel | null = null;
try {
  model = liveChatModel();
} catch {
  console.log("no model key: answering fixed commands only");
}
const FORGET = /^(?:forget me|reset|start over|clear memory)$/i;
// Each person gets this many agent replies a day, so one chat cannot spend the whole model budget.
const DAILY_CAP = Number(process.env.CHAT_DAILY_LIMIT ?? 40);
const used = new Map<string, { day: string; count: number }>();
const overCap = (person: string) => {
  const day = new Date().toISOString().slice(0, 10);
  const entry = used.get(person)?.day === day ? used.get(person)! : { day, count: 0 };
  entry.count++;
  used.set(person, entry);
  return entry.count > DAILY_CAP;
};

async function answer(person: string, text: string) {
  if (!model) return reply(text, load, contactsOf);
  const stores = openStores();
  const memory = new ChatMemory(process.env.SCOUT_DB?.trim() || ".data/radar.db");
  try {
    if (FORGET.test(text.trim())) {
      memory.forget(person);
      return ["done, i've forgotten our chat and what you told me about yourself"];
    }
    if (overCap(person)) return ["that's my limit for today, talk tomorrow?", "you can still text \"funded\" or \"contact 3\" for the basics"].concat(reply(text, load, contactsOf).slice(0, 1).filter(() => /^(?:funded|funding|contact|email)\b/i.test(text.trim())));
    return (await runAgent(person, text, model, { stores, live: { page: fetchPage, hasMail } }, memory)).messages;
  } catch (error) {
    console.log(`agent failed ${error instanceof Error ? error.name : "Error"}: falling back to commands`);
    return reply(text, load, contactsOf);
  } finally {
    memory.close();
    stores.close();
  }
}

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
    // Memory is per person, not per chat (Spectrum best practice).
    const person = `${message.platform}:${message.sender?.id ?? space.id}`;
    // Every text goes out lowercase and in short bubbles, the fixed-command replies included.
    const bubbles = (await answer(person, text)).flatMap((part) => splitReply(part));
    for (const [i, bubble] of bubbles.entries()) {
      if (i > 0) await Bun.sleep(typingPauseMs(bubble));
      await space.send(bubble);
    }
    console.log(`out ${message.platform}`);
  }).catch((error: unknown) => {
    console.log(`turn failed ${error instanceof Error ? error.name : "Error"}`);
  });
}
