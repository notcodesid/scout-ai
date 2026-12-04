// The server: keeps the chat bot running and runs the daily search once a day, in one container.
// `bun run serve`. Restarts the bot if it stops. The daily run's hour is DAILY_HOUR_UTC (default 6);
// it also runs at start when no data has been collected yet.
import { existsSync } from "node:fs";

const db = process.env.SCOUT_DB?.trim() || ".data/radar.db";
const hour = Number(process.env.DAILY_HOUR_UTC ?? 6);
const log = (line: string) => console.log(`[serve] ${new Date().toISOString()} ${line}`);

async function keepBotRunning() {
  for (let attempt = 0; ; attempt++) {
    log("starting chat bot");
    const bot = Bun.spawn(["bun", "src/index.ts"], { stdout: "inherit", stderr: "inherit", env: process.env });
    const code = await bot.exited;
    // Back off when it keeps failing (bad keys, Photon down), but never give up.
    const wait = Math.min(300_000, 5_000 * 2 ** Math.min(attempt, 6));
    log(`chat bot stopped (exit ${code}); restarting in ${Math.round(wait / 1000)}s`);
    await Bun.sleep(wait);
  }
}

let running = false;
async function daily(why: string) {
  if (running) return;
  running = true;
  log(`daily run (${why})`);
  try {
    const run = Bun.spawn(["bun", "src/daily/cli.ts", "--limit", process.env.DAILY_LIMIT ?? "40"], { stdout: "ignore", stderr: "inherit", env: process.env });
    log(`daily run finished (exit ${await run.exited})`);
  } finally {
    running = false;
  }
}

function scheduleDaily() {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  log(`next daily run at ${next.toISOString()}`);
  setTimeout(async () => {
    await daily("scheduled");
    scheduleDaily();
  }, next.getTime() - now.getTime());
}

if (!existsSync(db)) void daily("no data yet");
scheduleDaily();
await keepBotRunning();
