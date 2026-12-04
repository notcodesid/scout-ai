import type { Tweet } from "./contracts.ts";
import type { XProviders } from "./leads.ts";
import { nitterXProviders } from "./nitter.ts";

/**
 * The X source for a run. Free Nitter mirrors by default; X_SOURCE=twitterapi uses the paid
 * twitterapi.io (TWITTERAPI_KEY) instead.
 */
export function liveXProviders(): XProviders {
  return process.env.X_SOURCE?.trim().toLowerCase() === "twitterapi" ? twitterApiXProviders() : nitterXProviders();
}

/** X search through twitterapi.io (TWITTERAPI_KEY). */
export function twitterApiXProviders(): XProviders {
  const key = process.env.TWITTERAPI_KEY?.trim();
  if (!key) throw new Error("TWITTERAPI_KEY_REQUIRED");
  // The API allows few requests per second on small plans: space calls out and wait out a 429.
  const gap = Number(process.env.XLEADS_GAP_MS ?? 5500);
  let last = 0;
  let outOfCredits = false;
  return {
    async search(query, cursor) {
      if (outOfCredits) throw new Error("X API credits are used up");
      const url = `https://api.twitterapi.io/twitter/tweet/advanced_search?${new URLSearchParams({ query, queryType: "Latest", cursor })}`;
      for (let attempt = 0; ; attempt++) {
        await Bun.sleep(Math.max(0, last + gap - Date.now()));
        last = Date.now();
        const response = await fetch(url, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(40_000) });
        if (response.status === 429 && attempt < 3) {
          await Bun.sleep(gap * (attempt + 1));
          continue;
        }
        // Out of credits: every further call would fail the same way, so the rest of the run is refused at once.
        if (response.status === 402) {
          outOfCredits = true;
          throw new Error("X API credits are used up (twitterapi.io answered 402); add credits to the account that owns the key");
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = (await response.json()) as { tweets?: Tweet[]; has_next_page?: boolean; next_cursor?: string };
        return { tweets: body.tweets ?? [], nextCursor: body.has_next_page && body.next_cursor ? body.next_cursor : null };
      }
    },
  };
}
