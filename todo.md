# Scout: state and next steps

Scout does two things: finds Indian startups that just raised, and finds who is hiring right now. The front end is
chat (iMessage and WhatsApp). Everything else was removed on purpose: the landing page, the interview agent, the
company research and reviewer agents, the contact finder and the profile-fit ranking.

## What exists

| Part | Code | State |
|---|---|---|
| Funding agent | `src/radar/` | Run live: a 30-article run with 0 failures; reruns skip articles already read |
| Hiring agent, X | `src/x/` | Run live: about 25 leads per 7-day run from keyword search; funded companies' accounts are read directly |
| Hiring agent, LinkedIn | `src/hiring/` | Run live on 38 funded companies: 25 showed hiring evidence |
| Daily run and report | `src/daily/` | Tested with fakes; `--stored` checked against real data |
| Chat bot | `src/index.ts` | Type-checked and unit-tested only. Never run against a real phone |

## Not verified

- The chat bot on iMessage and on WhatsApp (no Spectrum or Meta credentials were available).
- The full `bun run daily` end to end in its current form (each stage was run live separately before the cleanup).

## Known limits

- **Funding agent:** only finds rounds that Indian startup outlets write about. The stage a model reports is not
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
