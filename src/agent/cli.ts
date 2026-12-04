// Talk to Scout in the terminal: `bun run chat` (type messages), or `bun run chat "msg 1" "msg 2"` for a scripted
// conversation. Uses the same agent, tools and memory as the phone bot. `--as NAME` picks whose memory; `--forget` clears it.
import { ChatMemory, liveChatModel, runAgent } from "./agent.ts";
import { openStores } from "../daily/pipeline.ts";
import { fetchPage, hasMail } from "../contact.ts";

const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const person = `terminal:${value("--as") ?? "me"}`;
const scripted = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--as");
const path = process.env.SCOUT_DB?.trim() || ".data/radar.db";
const stores = openStores(path);
const memory = new ChatMemory(path);
if (args.includes("--forget")) memory.forget(person);
const model = liveChatModel();
const deps = { stores, live: { page: fetchPage, hasMail } };

async function turn(text: string) {
  console.log(`\n> ${text}`);
  const started = Date.now();
  const result = await runAgent(person, text, model, deps, memory);
  for (const call of result.toolCalls) console.error(`  [tool] ${call.name} ${JSON.stringify(call.args)}`);
  console.error(`  [${result.steps} model calls, ${((Date.now() - started) / 1000).toFixed(1)}s]`);
  console.log(result.messages.join("\n---\n"));
}

try {
  if (scripted.length) for (const text of scripted) await turn(text);
  else for await (const line of console) if (line.trim()) await turn(line.trim());
} finally {
  memory.close();
  stores.close();
}
