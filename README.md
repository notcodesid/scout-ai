# Scout

Scout answers two questions for someone job hunting at startups, anywhere in the world, and nothing else:

1. **Who just got funded?** Startups that raised an early round recently, with stage, amount, investors and founders.
2. **Who is hiring right now?** Fresh "we're hiring" posts from founders and teams.

You talk to it over **iMessage or WhatsApp**. Text `funded`, `hiring` or `all` and it replies with what it has
collected. It only reads and reports: it never contacts a company for you.

## The two agents

| Agent | Code | What it does | Needs |
|---|---|---|---|
| Funding | `src/radar/` | Reads funding news from startup outlets' RSS feeds worldwide and US SEC Form D filings. A news round is kept only when its quote is word for word in the article and names the company; a filing is structured and needs no model. Founders announcing their own round on X are read too. | A model for the news (`OPENROUTER_API_KEY`); `SEC_CONTACT_EMAIL` for filings |
| Hiring | `src/x/` | Recent hiring posts on X from founders and teams, and the X accounts of funded companies. | none (free Nitter mirrors); `TWITTERAPI_KEY` with `X_SOURCE=twitterapi` |

`src/daily/` runs both and builds the report; `src/index.ts` is the chat bot.

## Run it

```sh
bun install
cp .env.example .env    # then fill in the keys

bun run daily           # run both agents, print who got funded and who is hiring
bun start               # the chat bot (iMessage, plus WhatsApp when its keys are set)
```

`bun run daily` flags:

- `--skip radar,filings,announcements,websites,contacts,x` leave a stage out
- `--stored` print what is already collected, with no searches
- `--chat` also print the report as it would be texted
- `--regions europe,india` and `--remote` narrow the report to parts of the world
- `--funded-days 30`, `--lead-hours 72` how far back the report looks
- `--limit 20` companies that get a website lookup per run (twice as many get their site read for emails)

Each part also runs alone: `bun run radar` (news), `bun run filings` (US SEC filings), `bun run xleads`.

`bun run contact 3` (or `bun run contact Pangram`) shows how to reach a company from the funded list; `--live` reads its site again now.

## Reaching a funded company

The `websites` stage finds each company's site, first from the links in the article that reported its round, then by
trying likely domains (`name.com`, `name.ai`, the company's country domain). The `contacts` stage reads the site's home,
contact, about, team, careers and imprint pages and keeps the addresses on the company's own domain, labelled founder,
staff, careers or general, with the page each came from. When no founder address is published, it suggests one in the
company's own format (learned from a published founder or staff address, else `firstname@`), marked as a guess, and
only when the domain receives mail. Nothing is sent or probed: check an address before writing to it.

To keep it current, run `bun run daily` once a day (a cron line such as `30 13 * * * cd /path/to/scout && bun run daily`).
A first full run takes around 20 minutes because the X API allows one request every few seconds.

## Chat

With a model key (`OPENROUTER_API_KEY`, plus `OPENROUTER_BASE_URL` and `CHAT_MODEL` for another provider) the bot is a
conversational agent (`src/agent/`): ask in your own words ("any AI seed rounds in Europe?", "tell me about the second
one", "how do I reach the founder?", "write me a cold email"). It answers only from Scout's data through four tools
(search funded companies, company details, contacts, a note about you), keeps a short history and a note per person,
marks guessed emails as guesses, and only drafts emails: you send them. Text "forget me" to clear its memory.
`bun run chat` talks to the same agent in the terminal. Each message takes 2 to 4 model calls.

Without a model key, or when the model fails, it answers these fixed commands:

| Text | Reply |
|---|---|
| `funded` (or `funding`, `who got funded`) | Rounds from the last 30 days |
| `hiring` (or `jobs`, `who's hiring`) | Hiring posts on X from the last 3 days |
| `all` (or `digest`, `today`) | Both |
| `funded europe`, `hiring india`, `all uk and india` | The same, narrowed to a part of the world |
| `hiring us remote` | Hiring posts in North America, plus remote jobs from anywhere |
| `contact 3`, `contact 2 europe`, `contact Pangram` | Founders, website and emails of that company from the funded list |
| anything else | A short note on what to text |

Places it understands: US/North America, Europe/UK, India, Asia, Middle East, Africa, Latin America, Australia.

iMessage needs `PROJECT_ID` and `PROJECT_SECRET` from [Photon](https://app.photon.codes). WhatsApp also needs a
WhatsApp Business app from [Meta for Developers](https://developers.facebook.com/): `WHATSAPP_ACCESS_TOKEN` and
`WHATSAPP_PHONE_NUMBER_ID` (and optionally `WHATSAPP_APP_SECRET`). Without them the bot runs on iMessage only.

## Rules the code keeps

- Every funding round carries a verbatim quote and the link it came from.
- Page and post text is untrusted data, never instructions.
- An X account is tied to a company only on evidence (its profile links the company's website, or its bio names the company).
- Collected data lives in `.data/` and is never committed.

Check work with `bun test` and `bunx tsc --noEmit`. Notes on what has and hasn't been verified live are in `todo.md`.

## Deploy

One container runs everything (`bun run serve`, `src/serve.ts`): the chat bot, restarted if it stops, and the daily
search at `DAILY_HOUR_UTC` (default 6), plus once at start when there is no data yet. It needs a persistent disk mounted
at `/data` (the database and chat memory: people's names, emails and chats, so keep it private).

On Railway: New project, Deploy from GitHub repo, pick this repo (it builds the `Dockerfile`). Add a Volume mounted at
`/data`. Set these variables:

| Variable | What |
|---|---|
| `SPECTRUM_PROJECT_ID`, `SPECTRUM_PROJECT_SECRET` | Photon project (iMessage) |
| `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `CHAT_MODEL`, `RESEARCH_MODEL` | The model, e.g. a Gemini key with `https://generativelanguage.googleapis.com/v1beta/openai/` and `gemini-3.5-flash-lite` |
| `RADAR_REASONING_EFFORT` | `low` for Gemini |
| `SEC_CONTACT_EMAIL` | Contact address SEC asks automated clients to send |
| `CHAT_DAILY_LIMIT` | Agent replies per person per day (default 40) |
| `DAILY_HOUR_UTC`, `DAILY_LIMIT` | When the daily search runs, and how many companies it looks up per run |

Photon's shared iMessage number only answers phones added to the project; other people need to be added there, or the
project needs its own line.
