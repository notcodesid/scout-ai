# Scout: state and next steps

Scout does two things: finds Indian startups that just raised, and finds who is hiring right now. The front end is
chat (iMessage and WhatsApp). Everything else was removed on purpose: the landing page, the interview agent, the
company research and reviewer agents, the contact finder and the profile-fit ranking.

## Rebuild in progress: direct sources, global

Scout is moving from search services to the places funding news starts, worldwide, one step at a time.
Each step is finished and checked before the next begins.

- [x] **1. Clear out.** LinkedIn hiring check removed. Websites are now found without a search service
      (likely domains are tried and accepted only when the page names the company and its line of business):
      live on 12 known companies it found 6, none wrong. Exa stays for funding news until step 4 replaces it.
- [x] **2. One data model** for a round from any source: country, region, the amount in US dollars (read from
      dollars, euros, pounds, rupees and others at rough rates), and every place the round was seen. A filing's
      amount outranks a news figure, which outranks a post's claim. The 38 stored companies load in the new shape.
- [x] **3. SEC Form D collector** (`bun run filings`): US filings, free, no model. Live on 3 days of filings it
      listed 574, skipped 391 funds and holding vehicles without downloading them, read 183 and kept 54 early
      rounds in 39 seconds; a rerun skipped all 574 in 2 seconds. Rounds on SAFEs and convertible notes count.
      Limits: a Form D gives no stage and no description, the people named are executives (usually but not always
      founders), and some kept companies are not startups (a few mining and services firms file under "Other").
- [x] **4. News RSS collector.** The funding agent reads 21 outlets' feeds directly (US, Canada, Europe, India,
      Asia, Africa, Middle East, Latin America, Oceania); a word filter picks the funding stories and only those
      reach the model. Exa is removed. Live: 3 days of feeds gave 76 funding stories; the first 30 produced 18
      verified rounds with no failures. Rounds above about $150M are dropped whatever they are called.
      Limits: a run reads 30 stories (RADAR_MAX_ARTICLES), so a busy period needs more than one run; a few
      outlets refuse automated readers (Crunchbase News, FinSMEs, e27) and are not included.
- [x] **5. Founder funding announcements on X** (`src/x/announce.ts`, part of `bun run daily`). No model: a post
      is kept when a founder or the company's own account opens by stating its own round with a stage or a sum.
      Live: 101 posts gave 8 announcements, all genuine on inspection, and 12 X accounts for those companies.
      The first version kept 7 of which 2 were right; memories, quotations, advice, funds and investors are now
      dropped. Limits: wording outside the patterns is missed (most real announcements in the sample still were),
      and a company named only by its handle keeps the handle's spelling.
- [x] **6. Hiring on X, global, around known founders.** The India filter is gone; every lead records where the
      job is, its region and whether it is remote. Accounts of all funded companies are read ten per search, and
      founders who announce a round on X are added automatically. Live (72 hours, 49 searches, no failures):
      250 posts from keyword search. The first pass kept 42, of which about 26 were genuine openings on a hand
      check (59%); after filtering spam rings, career news, hot takes and commission gigs it keeps 29, of which
      23 are clearly genuine (79%) and 4 more are borderline. Known accounts (39 accounts at 24 funded
      companies, 11 watched founders) gave 3 more. Limits: accounts are proven for only 24 of 121 funded
      companies, and each run looks up just a few more because the X API is slow; "team" posts are weaker
      evidence than founder posts.
- [x] **7. Report and chat with a region filter.** `funded europe`, `hiring india`, `hiring us remote` in chat;
      `--regions` and `--remote` on `bun run daily`. Checked against the stored data: each reply is a few
      messages of under 900 characters. The chat itself is still untested on a real phone.
- [x] **8. Measure, document, PR.** One full live `bun run daily` on 4 Dec 2026, every stage in one process:
      news read 30 stories and kept 23 verified rounds (21 new); filings listed 574 and skipped them all as
      already read; announcements read 98 posts and found the same 8 as before (0 new); websites found 2 of 6;
      the X hiring stage then stopped because the X API credits ran out, and the run still finished and wrote
      the report (103 funded companies in 30 days, 31 hiring posts in 72 hours from earlier runs). The X hiring
      numbers are therefore the ones measured in step 6, not from this run.

## What exists

| Part | Code | State |
|---|---|---|
| Funding agent | `src/radar/` | Run live: a 30-article run with 0 failures; reruns skip articles already read |
| Hiring agent, X | `src/x/` | Run live: about 25 leads per 7-day run from keyword search; funded companies' accounts are read directly |
| Daily run and report | `src/daily/` | Run live end to end once; a stage that fails (X credits ran out) does not stop the others |
| Chat bot | `src/index.ts` | Type-checked and unit-tested only. Never run against a real phone |

## Not verified

- The chat bot on iMessage and on WhatsApp (no Spectrum or Meta credentials were available).
- The full `bun run daily` end to end in its current form (each stage was run live separately before the cleanup).

## Known limits

- **Funding agent:** news covers rounds that the listed outlets write about; filings cover the US only. The stage a model reports is not
  checked against the page; founder names are only checked to appear on the page, so a reporter's byline can slip in.
  A run needs about 15 model calls; some free model tiers allow only 20 a day.
- **X keyword search:** filtering is by wording. Measured once: about 88% of leads were right, and it caught roughly
  half of the real leads in the sample before two fixes; not re-measured since.
- **Funded companies on X:** accounts were proven for 16 of 38 companies, and none posted an opening in the week
  checked. They announce openings on LinkedIn, which is why the LinkedIn check stays.
- **Speed:** the X API allows one request every few seconds, so a first full run takes around 20 minutes.
- **Dates:** LinkedIn post dates are day-level; X timestamps are exact.

## Next

- [ ] Run the daily job on a schedule, with keys stored in the environment rather than typed in.
- [ ] Have the bot text the user when something new appears, instead of only answering.
- [ ] Test the chat bot on a real iMessage line and a real WhatsApp number.
- [ ] Let a user narrow the report by role or city from chat.

## Reaching funded companies

- [x] **Websites from funding articles.** The article's links first, then likely domains, including the company's
      country domain; a country domain of another country is rejected. Live: websites known for 71 of 142 funded
      companies, up from 9; two wrong matches found by hand were removed and the rule that caught one was added.
- [x] **Emails from company sites.** Live on 71 sites in 91 seconds: 44 publish at least one address on their own
      domain (2 a founder's own, 1 a staff member's, 5 a careers address); 21 more get only a guessed founder address;
      6 give nothing. Guesses are marked as guesses and are only made when the domain receives mail.
- [ ] Websites for the other 71 companies: outlets that block automated readers (EU-Startups) hide the article links.

## Chat agent

- [x] **Conversational Scout.** A model with four tools over Scout's data and per-person memory. Live on Gemini
      3.5 Flash-Lite in the terminal: 9 messages, 2 model calls each (4 for one), 1 to 12 seconds. It followed "the
      second one", labelled guessed emails, saved the person's background, wrote a specific cold email, refused to
      invent a personal email or phone number, and said plainly when nothing matched.
- [ ] Run it on a real phone (needs Photon keys and a host).
