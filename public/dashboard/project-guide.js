export const EXAMPLE = `{
  "problem": null,
  "lastTradeAt": "2026-12-27T11:32:00Z",
  "day": { "total": 12.5, "own": 8 },
  "month": { "total": 310, "own": 190 },
  "quarter": { "total": 870, "own": 540 },
  "capital": { "total": 5000, "own": 3000 }
}`;

export const reportUrl = (id) => `${location.origin}/api/projects/${id}/report`;

export const agentGuide = ({ id, name, token }) => `# Report the health and results of "${name}" to Stashboard

Stashboard is a dashboard. It never connects to this project: the project sends it a small JSON report once a minute.
Add that to this codebase, following its existing language, structure and conventions.

## Recipients

A project can have several participants, each with their own address and token. Keep all of them in one list from the
start, even for one person. Use the environment or the project's existing secret store, for example:

STASHBOARD_REPORTS="address|token, address|token"

The entry to add:

${reportUrl(id)}|${token}

Search the codebase and its settings for "stashboard" first, since the project may already report to someone:

- If there is a list, add this entry to it. Never replace, reuse or remove an entry that is already there.
- If there is a single address and token, turn them into the list and move them into it, in the deployed settings too,
  before the new version starts. Do not keep two ways to set a recipient.
- Collect the figures once and send the same report to everyone, each with their own token.
- Send to each one independently, so that a failure or a wrong token of one does not stop the others.

The token is a secret that only allows sending reports for this project. Do not commit or log it.

## Request

POST ${reportUrl(id)}
Authorization: Bearer ${token}
Content-Type: application/json

Send from the server side: requests from a web page on another site are refused.

## Body

${EXAMPLE}

Every field is optional and may be null. Each report replaces the previous one, so always send every field you know.

| Field | Type | Meaning |
| --- | --- | --- |
| problem | string or null | What is wrong right now, in a few plain words, such as "Price feed disconnected". null when everything works. Cut to 200 characters. |
| lastTradeAt | string or null | Time of the last trade or other main action, ISO 8601 in UTC. |
| day | object or null | Realized profit over the last 24 hours. |
| month | object or null | Realized profit over the last 30 days. |
| quarter | object or null | Realized profit over the last 90 days. |
| capital | object or null | Money the project works with now. |
| logo | string or null | Small image as a data URI, such as "data:image/svg+xml;base64,...". PNG, JPEG, WebP, GIF, ICO or SVG. |

day, month, quarter and capital have the same shape: { "total": number or null, "own": number or null }.
- total is the whole project, own is the part that belongs to all its participants together, without clients. Without
  clients, send only total.
- Do not divide own between the participants. Each one sets their share in Stashboard, which applies it to own.
- Amounts are plain JSON numbers in US dollars, not strings. A loss is negative. Convert other currencies first.
- The periods are rolling windows that end now, not calendar days or months.
- Profit is realized only, after fees. Leave out unrealized profit, deposits and withdrawals.
- Send null for a figure that is unknown. Do not send 0 or an estimate instead.

The whole body is at most 16 KB, the logo included.

## When to send

- Once every 60 seconds, and once at startup. After 5 minutes without a report the project is shown as silent.
- Keep sending while there is a problem, with problem filled in. Set it back to null when the problem is over.
- Set problem only for what needs the owner's attention: a lost connection, rejected orders, a stopped strategy. A quiet
  market is not a problem.
- Report from the process that does the work, so that silence means it stopped. A separate cron job would keep
  reporting after the project died.

## Answers

- 200 {"ok":true}: accepted.
- 400 {"error":"..."}: the body is wrong, and the error says where.
- 401: the project was removed or the token is wrong.
- 413: the body is over 16 KB.

## Requirements

- Reporting must never slow down, block or crash the project. Send in the background with a timeout of 10 seconds, catch
  every error and log it without the token.
- Do not retry at once or queue missed reports. The next one a minute later is enough.
- Only read the project's data. Do not change how it trades or works.
- Never put keys, addresses or personal data in the report.

## Check

Send one report by hand and expect {"ok":true}:

curl -X POST '${reportUrl(id)}' \\
  -H 'Authorization: Bearer ${token}' \\
  -H 'Content-Type: application/json' \\
  -d '{ "problem": null }'

Then run the project and confirm that a report is accepted every minute and that its figures match the project's own
records. Add a test for how the report is built if the project has tests.
`;
