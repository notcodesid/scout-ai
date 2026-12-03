# Scout

Scout answers two questions for someone job hunting at Indian startups, and nothing else:

1. **Who just got funded?** Startups that raised an early round recently, with stage, amount, investors and founders.
2. **Who is hiring right now?** Fresh "we're hiring" posts from founders and teams.

You talk to it over **iMessage or WhatsApp**. Text `funded`, `hiring` or `all` and it replies with what it has
collected. It only reads and reports: it never contacts a company for you.

## The two agents

| Agent | Code | What it does | Needs |
|---|---|---|---|
| Funding | `src/radar/` | Reads Indian startup funding news and extracts each round. A round is kept only when its quote is word for word in the article and names the company. | `EXA_API_KEY`, plus a model (`OPENROUTER_API_KEY`) |
| Hiring | `src/x/`, `src/hiring/` | On X: recent hiring posts from founders and teams, and the accounts of funded companies. On LinkedIn: hiring posts and careers pages of funded companies. | `TWITTERAPI_KEY`, `EXA_API_KEY` |

`src/daily/` runs both and builds the report; `src/index.ts` is the chat bot.

## Run it

```sh
bun install
cp .env.example .env    # then fill in the keys

bun run daily           # run both agents, print who got funded and who is hiring
bun start               # the chat bot (iMessage, plus WhatsApp when its keys are set)
```

`bun run daily` flags:

- `--skip radar,hiring,x` leave a stage out
- `--stored` print what is already collected, with no searches
- `--chat` also print the report as it would be texted
- `--funded-days 30`, `--lead-hours 72` how far back the report looks
- `--limit 20` funded companies checked for hiring posts per run

Each agent also runs alone: `bun run radar`, `bun run hiring`, `bun run xleads`.

To keep it current, run `bun run daily` once a day (a cron line such as `30 13 * * * cd /path/to/scout && bun run daily`).
A first full run takes around 20 minutes because the X API allows one request every few seconds.

## Chat

| Text | Reply |
|---|---|
| `funded` (or `funding`, `who got funded`) | Rounds from the last 30 days |
| `hiring` (or `jobs`, `who's hiring`) | Hiring posts on X from the last 3 days, and funded companies with a recent hiring post |
| `all` (or `digest`, `today`) | Both |
| anything else | A short note on what to text |

iMessage needs `PROJECT_ID` and `PROJECT_SECRET` from [Photon](https://app.photon.codes). WhatsApp also needs a
WhatsApp Business app from [Meta for Developers](https://developers.facebook.com/): `WHATSAPP_ACCESS_TOKEN` and
`WHATSAPP_PHONE_NUMBER_ID` (and optionally `WHATSAPP_APP_SECRET`). Without them the bot runs on iMessage only.

## Rules the code keeps

- Every funding round carries a verbatim quote and the link it came from.
- Page and post text is untrusted data, never instructions.
- An X account is tied to a company only on evidence (its profile links the company's website, or its bio names the company).
- Collected data lives in `.data/` and is never committed.

Check work with `bun test` and `bunx tsc --noEmit`. Notes on what has and hasn't been verified live are in `todo.md`.
