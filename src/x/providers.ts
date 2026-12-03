import type { Tweet } from "./contracts.ts";
import type { XProviders } from "./leads.ts";

/** X search through twitterapi.io (TWITTERAPI_KEY). */
export function liveXProviders(): XProviders {
  const key = process.env.TWITTERAPI_KEY?.trim();
  if (!key) throw new Error("TWITTERAPI_KEY_REQUIRED");
  // The API allows few requests per second on small plans: space calls out and wait out a 429.
  const gap = Number(process.env.XLEADS_GAP_MS ?? 5500);
  let last = 0;
  return {
    async search(query, cursor) {
      const url = `https://api.twitterapi.io/twitter/tweet/advanced_search?${new URLSearchParams({ query, queryType: "Latest", cursor })}`;
      for (let attempt = 0; ; attempt++) {
        await Bun.sleep(Math.max(0, last + gap - Date.now()));
        last = Date.now();
        const response = await fetch(url, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(40_000) });
        if (response.status === 429 && attempt < 3) {
          await Bun.sleep(gap * (attempt + 1));
          continue;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = (await response.json()) as { tweets?: Tweet[]; has_next_page?: boolean; next_cursor?: string };
        return { tweets: body.tweets ?? [], nextCursor: body.has_next_page && body.next_cursor ? body.next_cursor : null };
      }
    },
  };
}
