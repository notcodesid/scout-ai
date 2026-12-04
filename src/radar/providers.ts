import OpenAI from "openai";
import { RADAR_LIMITS } from "./contracts.ts";
import { fetchText, readFeeds } from "./feeds.ts";
import type { RadarProviders } from "./radar.ts";

/** A free OpenRouter model. Any OpenAI-compatible model works; set RESEARCH_MODEL to change it. */
const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";

export function liveRadarProviders(): RadarProviders {
  if (!process.env.OPENROUTER_API_KEY?.trim()) throw new Error("OPENROUTER_API_KEY_REQUIRED");
  // The radar's own client: a long roundup can take over a minute to extract,
  // longer than the research client's timeout allows.
  const client = new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    maxRetries: 0,
    timeout: RADAR_LIMITS.modelTimeoutMs,
    defaultHeaders: { "X-Title": "scout" },
  });
  const effort = process.env.RADAR_REASONING_EFFORT?.trim();
  let lastCall = 0;
  return {
    // Every feed is read in one go; the query is not used.
    news: async (_query, since) => (await readFeeds(fetchText, since)).articles,
    async model(messages) {
      // Free tiers allow only a few requests a minute, so calls are spaced out.
      const wait = lastCall + RADAR_LIMITS.callGapMs - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      lastCall = Date.now();
      const response = await client.chat.completions.create({
        model: process.env.RESEARCH_MODEL || DEFAULT_MODEL,
        messages,
        // Reasoning models spend output tokens on thinking, so a list of rounds needs headroom.
        max_tokens: RADAR_LIMITS.maxTokensPerCall,
        response_format: { type: "json_object" },
        ...(effort ? { reasoning_effort: effort as OpenAI.ReasoningEffort } : {}),
      });
      if (response.choices[0]?.finish_reason === "length") throw new Error("MODEL_OUTPUT_TRUNCATED");
      const message = response.choices[0]?.message;
      if (!message) throw new Error("MODEL_EMPTY_RESPONSE");
      return { message };
    },
  };
}
