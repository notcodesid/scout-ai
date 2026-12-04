import { describe, expect, test } from "bun:test";
import { AGENT_LIMITS, ChatMemory, runAgent, splitReply, type ChatModel } from "../src/agent/agent.ts";
import { findCompany, runTool } from "../src/agent/tools.ts";
import { openStores } from "../src/daily/pipeline.ts";
import type { Round } from "../src/radar/contracts.ts";

const now = new Date("2026-12-04T12:00:00Z");
const round = (company: string, extra: Partial<Round> = {}): Round => ({
  company, whatItDoes: "AI agents for compliance", stage: "seed", amount: "$3M", investors: ["Fixture Ventures"], founders: ["Asha Rao"],
  sector: "software-ai", announcedOn: "2026-12-02", city: "London", country: "United Kingdom", website: "https://acme.dev/",
  sourceUrl: `https://news.example/${company}`, sourceId: "s", quote: `${company} raised $3M`, ...extra,
} as Round);

function setup() {
  const stores = openStores(":memory:");
  stores.radar.record(round("Acme"), now);
  stores.radar.record(round("Berlin Bio", { sector: "healthcare-biotech", stage: "series-a", amount: "$30M", city: "Berlin", country: "Germany", whatItDoes: "Cell therapy", website: null }), now);
  stores.radar.record(round("Old Co", { announcedOn: "2026-09-01" }), now);
  stores.contacts.save("acme", { company: "Acme", website: "https://acme.dev/", founders: ["Asha Rao"], emails: [{ address: "hello@acme.dev", kind: "general", source: "https://acme.dev/contact" }], guesses: [{ address: "asha@acme.dev", founder: "Asha Rao", basis: "firstname@" }], pagesRead: 3, checkedAt: now.toISOString() });
  return { stores, memory: new ChatMemory(":memory:"), deps: { stores, now: () => now } };
}

/** A model that plays back a fixed script of replies and records what it was sent. */
function scripted(replies: object[]) {
  const seen: { messages: unknown[]; tools: unknown[] }[] = [];
  const model: ChatModel = async (messages, tools) => {
    seen.push({ messages: structuredClone(messages), tools });
    return { role: "assistant", content: null, refusal: null, ...(replies.shift() ?? { content: "done" }) } as never;
  };
  return { model, seen };
}
const call = (id: string, name: string, args: object) => ({ content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

describe("tools", () => {
  test("search filters by region, stage, sector, size, words and age", async () => {
    const { deps } = setup();
    const run = (args: object) => runTool("search_funded", args as Record<string, unknown>, deps, () => {}) as Promise<{ total: number; results: { company: string }[] }>;
    expect((await run({})).results.map((r) => r.company)).toEqual(["Acme", "Berlin Bio"]);
    expect((await run({ regions: ["europe"], stages: ["series-a"] })).results.map((r) => r.company)).toEqual(["Berlin Bio"]);
    expect((await run({ query: "compliance" })).results.map((r) => r.company)).toEqual(["Acme"]);
    expect((await run({ min_usd_millions: 10 })).results.map((r) => r.company)).toEqual(["Berlin Bio"]);
    expect((await run({ days: 120 })).total).toBe(3);
    expect((await run({ regions: ["mars"] })).total).toBe(2); // unknown values are ignored, not trusted
  });

  test("details and contacts come from the store; unknown companies are an error, not a guess", async () => {
    const { deps } = setup();
    expect(findCompany(deps.stores.radar.all() as never, "acme")?.company).toBe("Acme");
    expect(await runTool("company_details", { company: "Acme" }, deps, () => {})).toMatchObject({ founders: ["Asha Rao"], website: "https://acme.dev/", contactsChecked: true });
    expect(await runTool("find_contacts", { company: "Acme" }, deps, () => {})).toMatchObject({ emails: [{ address: "hello@acme.dev" }], guesses: [{ address: "asha@acme.dev" }] });
    expect(await runTool("find_contacts", { company: "Berlin Bio" }, deps, () => {})).toMatchObject({ note: "No website known, so no email could be looked up." });
    expect(await runTool("company_details", { company: "Nope" }, deps, () => {})).toMatchObject({ error: expect.stringContaining("No funded company") });
  });
});

describe("agent loop", () => {
  test("calls tools, answers, and remembers the person across turns", async () => {
    const { memory, deps } = setup();
    const first = scripted([
      call("1", "search_funded", { regions: ["europe"] }),
      { content: "1. Acme (London)\n2. Berlin Bio (Berlin)" },
    ]);
    const turn = await runAgent("p1", "who got funded in europe?", first.model, deps, memory);
    expect(turn.messages).toEqual(["1. acme (london)\n2. berlin bio (berlin)"]);
    expect(turn.toolCalls).toEqual([{ name: "search_funded", args: { regions: ["europe"] } }]);
    // The tool result went back to the model before it answered.
    const toolMessage = (first.seen[1]!.messages as { role: string; content: string }[]).find((m) => m.role === "tool")!;
    expect(JSON.parse(toolMessage.content).results.map((r: { company: string }) => r.company)).toEqual(["Acme", "Berlin Bio"]);

    const second = scripted([call("2", "remember_about_user", { note: "Backend engineer, Go." }), { content: "Noted." }]);
    await runAgent("p1", "I'm a backend engineer, Go", second.model, deps, memory);
    const third = scripted([{ content: "You're a backend engineer." }]);
    await runAgent("p1", "what do you know about me?", third.model, deps, memory);
    const sent = third.seen[0]!.messages as { role: string; content: string }[];
    expect(sent[0]!.content).toContain("what you know about this person: Backend engineer, Go.");
    expect(sent.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["who got funded in europe?", "I'm a backend engineer, Go", "what do you know about me?"]);
    // Another person shares nothing.
    expect(memory.load("p2")).toEqual({ history: [], note: "" });
    memory.forget("p1");
    expect(memory.load("p1").note).toBe("");
  });

  test("stops calling tools after the step limit and still answers", async () => {
    const { memory, deps } = setup();
    const loop = scripted(Array.from({ length: AGENT_LIMITS.maxSteps - 1 }, (_, i) => call(String(i), "search_funded", {})));
    const turn = await runAgent("p3", "loop", loop.model, deps, memory);
    expect(turn.steps).toBe(AGENT_LIMITS.maxSteps);
    expect(loop.seen.at(-1)!.tools).toEqual([]);
    expect(turn.messages).toEqual(["done"]);
  });

  test("an email no tool returned sends the model back, and is removed if it insists", async () => {
    const { memory, deps } = setup();
    const fixed = scripted([
      { content: "try hello@silentwaves.tech" },
      call("1", "find_contacts", { company: "Acme" }),
      { content: "best bet is hello@acme.dev" },
    ]);
    const turn = await runAgent("p5", "contacts for acme", fixed.model, deps, memory);
    expect(turn.messages).toEqual(["best bet is hello@acme.dev"]);
    const insists = scripted(Array.from({ length: AGENT_LIMITS.maxSteps }, () => ({ content: "email made@up.com" })));
    expect((await runAgent("p6", "email?", insists.model, deps, memory)).messages).toEqual(["email (no verified email)"]);
  });

  test("a model failure reaches the caller, so the bot can fall back to commands", async () => {
    const { memory, deps } = setup();
    await expect(runAgent("p4", "hi", async () => { throw new Error("429"); }, deps, memory)).rejects.toThrow("429");
  });
});

test("replies go out as short lowercase bubbles without markdown", () => {
  expect(splitReply("**Top picks**\n\n1. Pangram - $50M Series A\n\n- Email: Max@Pangram.com (a guess)")).toEqual([
    "top picks", "1. pangram - $50m series a", "email: max@pangram.com (a guess)",
  ]);
  const long = splitReply(`${"a".repeat(400)}\n${"b".repeat(400)}`, 700);
  expect(long).toEqual(["a".repeat(400), "b".repeat(400)]);
  // A drafted email is one paragraph of several lines and stays one bubble to copy.
  expect(splitReply("Hi Max,\nSaw the round.\nBest,\nSid")).toEqual(["hi max,\nsaw the round.\nbest,\nsid"]);
});
