# How Stashboard works

This is the reference for anyone changing the code. The code itself carries no comments: the reasons behind
it live here, next to the user-facing [README](../README.md).

## Project layout

```text
src/
  main.ts          entry point: builds the server, starts the schedule and backups, listens
  lib/             config loading and JSON over HTTP with safe error text
  domain/          pure logic, no I/O: addresses, exchange balances and prices, asset rules, portfolio maths,
                   average cost, explorer links, heat score, indicators, notification texts, types
  storage/         SQLite: schema and migrations, one module per concern, and the vault for secrets
  sources/         one client per external API: Binance, Bybit, OKX, Gate, BingX, Zerion, Lighter, Aster,
                   TonAPI, Hedera, market data, Fear & Greed, Web Push, and readers of Zerion, Bybit and
                   TonAPI history
  services/        processes that combine them: collection, signals, categories, logos, exchanges, shares, views,
                   the board, notifications, average cost and the sync of trade records
  auth/            password hashing, TOTP, attempt limiting, the setup QR code, Telegram launch data
  server/          HTTP: context, access control, static files, the collection and record schedules, routes by
                   area
  cli/             console commands: check, collect, auth-reset, demo
public/
  common/          served to every page: core components (ui.js) and base, component and sign-in styles
  dashboard/       the dashboard: index.html, main.js and one module per part of the page, its styles
  login/ setup/    the sign-in and first-run pages
  share/           the public page a shared link opens
  telegram/        the page the bot opens, which signs the person in and goes on to the dashboard
  sw.js            the service worker that shows notifications, served from the root
test/              mirrors src/, plus tests of the server over HTTP, the page modules and the layering
docs/              this file, the self-hosting guide and the user guide
assets/            the logo, the square icon the home-screen PNGs are drawn from, the Telegram bot picture, and the README screenshots
```

Dependencies point down: `lib` ← `domain` ← `storage`, `sources` ← `services` ← `server`, `cli` ← `main`. `domain`
does no I/O and imports only `lib`, so it is tested without a database or a network. `test/architecture.test.ts`
fails when a module imports a layer it should not, when a new folder in `src` has no place in the layering, and
when a module exports a name that no other module or test imports. The compiler refuses unused variables,
imports and parameters, so code that nothing reaches does not stay.

The server is assembled by `createApp` from a `Context` (config, database, resolvers, whether sign-in is set up)
that `createContext` builds from the environment or that a test passes in. Routes live in `server/routes` by area
(sign-in, dashboard, accounts, shares, people); `server/collection.ts` owns the schedule, the progress of a run
and the update gate.
`test/server/access.test.ts` drives the whole app through `app.inject` to check who may open what.

On the page, `dashboard/main.js` loads data and renders; every other module owns one part of the page and
exports its render function. Modules that need to reload or re-render call `actions.load` or
`actions.renderAll` from `state.js`, which `main.js` fills in, so no module imports `main.js` and the import
graph has no cycles. `main.js` imports the modules that only register event handlers (dialogs, settings,
sharing, views) by name, since nothing else would load them. `test/web/modules.test.ts` checks that every module
is reached from `main.js`, that every imported name is exported and every exported name imported, and that
there are no cycles.

## Collection

A run reads everyone's accounts, one person at a time in the order they joined, the admin first, and writes
each person's as a snapshot of their own as soon as their accounts are read. Each person's accounts are read from the largest balance at the last read down, the order their page
lists them in, so on each page the marks move along the list in one go. An account that fails is
recorded as an error and the others go on; the failed one keeps showing its last good balances, marked out of
date.

Nothing of a person is stored until all of their accounts have been read. Then holdings that come from an
earlier answer of a source (see Zerion below) take the price this run found for the same symbol, in their
accounts or anyone's read before, or for the token a `W`-wrapper wraps (WETH takes ETH's price), keeping
their quantity. Only then is their snapshot written, so a page never sees half of a person's update. An
account removed while the run read it, alone or with the person who held it, is left out, and a person with
nothing left gets no snapshot.

For that person the update is over then: `/api/progress` and `/api/portfolio` say `collecting: false` to
them, the page loads their new balances, and an **Update now** they pressed answers, while the run goes on to
the others. The button stays greyed out until the run ends, since another cannot start before. This holds for
full updates only. When a new account is read on its own, its owner waits for the signals of its assets too, and
a person with an account still queued to be read is not done.

An EVM address is read three times: by Zerion for chains and protocols, and by Lighter and Aster for what
sits on their exchanges. Zerion lists the deposit into Lighter on Ethereum too, as protocol `lighter`; that position is
dropped, since Lighter's own answer includes unrealised PnL and the Robinhood Chain exchange, which Zerion does
not see. History read before this was noticed is cleaned the same way by a migration.

While a run is going, the collector reports each account as waiting, being read, waiting on a source, done
or failed. The server keeps that state and serves it at `/api/progress`, to each person only for their own
accounts, until their part is saved; after the accounts it reports the signals phase. While none of a person's accounts has started,
`startsIn` estimates how long until the first one does: the accounts still ahead of it, times the average time
an account has taken in this run (3 seconds until one has finished).

After the balances, signals are recomputed in the update that starts nearest to `schedule.signalsMinutes` after
the update that last recomputed them: when the time between the two starts is at least `schedule.signalsMinutes`
less half the gap between updates. `signals_at` in `settings` keeps that start, not the end of the recompute.
Measured from the end, a minute or so after the start, the update four hours later fell short by those seconds,
and with hourly updates heat was recomputed every five hours instead of four. Updates also start a few seconds
early or late, so a strict four hours from start to start would miss now and then; half a gap of slack picks the
nearest update either way. Logos and
categories of newly seen assets are fetched in the background: they are cosmetic and never hold up an update.

### How often

An update reads everyone's accounts, since they share one run and one Zerion key. Updates, scheduled or asked
for, are kept far enough apart that a whole day of them fits in Zerion's daily allowance (`domain/updates.ts`).
With E EVM wallets and S Solana wallets across all people, an update costs E + S reads of plain tokens, and
positions in protocols cost E reads each time they are due. Of the allowance L (from Zerion's answers, kept in
`settings` as `zerion_day_limit` so a restart knows it, and assumed to be 500 until the first answer), 90% is
planned and the rest is left for adding accounts and retries:

- positions in protocols are read at most every `max(55 min, 24 h × E / (0.9 L / 4))`, keeping them inside
  the quarter of the allowance Zerion sets aside for them;
- what is left after them, `0.9 L − E × 24 h / that interval`, divided by E + S, is how many updates fit in a
  day, and its inverse is the gap between updates, at least 10 minutes (the time plain tokens are reused for).

Both intervals are rounded up to 5 minutes. Without EVM or Solana wallets only a one-minute pause remains. For
example, a key of 300 requests a day with 6 EVM and 2 Solana wallets gives an update every hour and positions
in protocols every 2 h 10 min. A key of 2,000 gives the 10-minute floor and 55 minutes.

The schedule runs every `schedule.balancesMinutes` (at least 5), or every gap when the gap is longer, counted
from the start of the last update, whether it was scheduled or asked for, so an update asked for on the page
pushes the next scheduled one back and the day's count stays within the plan. The start of the last update is
kept in `settings` (`collected_all_at`). On start, an update runs only if the last one is older than the
schedule, so a restart or a deploy does not trigger a collection by itself.

### Manual updates

An update asked for on the page is refused while one runs, until the gap above has passed since the last one
started, and, when there are EVM or Solana wallets, while Zerion's daily allowance is used up. The server
answers 429 with the reason and when updates are possible again. `/api/portfolio` and `/api/progress` carry
the same answer, so the page disables its update button, says why on hover (and next to the view's title when the
wait is long), and enables it again by itself when the time comes. A page open since before a run started
learns of it only when its button is pressed: the 429 makes it follow the running update, its button stays
disabled, and the line says when this person's accounts start.

### Adding an account

A wallet or exchange that has just been added is read on its own, straight away and whatever the gap: the run reads
that one account and writes a snapshot holding only it. The history carries every other account forward, so nothing
else changes. It costs one or two Zerion requests for an EVM or Solana wallet, which the 10% left out of the plan
covers, and it does not count as an update, so it neither waits for the gap nor moves the schedule. Right after it,
signals and price changes are computed for that account's assets alone, so a new person sees heat and estimated
changes at once instead of after the next full signals run. Updates and such reads go through one queue, so they
never overlap. An account removed while waiting in the queue is skipped without a snapshot.

### History

Categories that never reach 0.1% of the portfolio's peak are left out of the chart, so leftovers of a few
cents do not show up as a band or a legend entry.

The history chart sums the value of every one of the person's accounts per category at every snapshot that
read one of them, so it starts when they added their first account. An account that failed in a
snapshot keeps its previous value there, so a source being down does not show as a drop in net worth. Long
ranges are thinned evenly to 240 points, always keeping the most recent one.

The 24-hour, 7-day and 30-day changes are the market's part of the difference from the snapshot at or before
that time (see Deposits and withdrawals), so a deposit, a withdrawal or an account added in between is not growth.
When the accounts read by then hold less than half of today's net worth (in absolute value, so a loan counts), the change
from history is not given and the estimate below stands in. The page learns when history will cover enough from
`historySince`: the first read of the account that brings the accounts first read by then to half of today's net
worth, oldest first.

### Deposits and withdrawals

`domain/flows.ts` splits every step of the history, from one snapshot to the next, into the market, money moved in or
out, and accounts added. `/api/history` returns the points with the marks and the sums of the period, and the changes
in `/api/portfolio` come from the same steps, so the two agree.

- **From balances.** For each account and symbol, the change in quantity at the current price is money moved, and the
  rest is the market. Quantity is value over price, so a loan counts below zero. The sums are taken over all accounts,
  so a trade, a loan and a move between own accounts come to about nothing.
- **Noise.** Without a transfer record, a step under a dollar, 0.5% of what is held or 5% of the step's turnover goes
  to the market: rewards, interest, fees, slippage.
- **Balances that earn.** Stablecoins in futures wallets and in Bybit's unified account, which is read at its equity,
  change with the result of positions. Such a change only offsets an opposite one elsewhere (money moved into futures)
  and is otherwise the market. So a deposit straight into a futures wallet on an exchange without records reads as
  growth. OKX's trading account and Gate's unified account count as plain balances, since no records would show their
  deposits otherwise, and a large futures result there can read as a deposit or a withdrawal.
- **Records.** The transfers read for the average cost are matched to the step whose balance changed by the same
  amount within 10%, up to a day before the record or one step after. For Bybit a record decides the amount, matched or
  not. For wallets it only confirms it: a protocol deposit or a spam token has records that are no withdrawal or
  deposit. Without a confirming record the amount is shown with `≈`. Bybit records come with the daily read, so until
  then its stablecoin transfers are in the market's part.
- **Marks.** Money that returns within a day cancels out and has no mark. Within seven days it cancels when the
  accounts' records are read past that time and show no transfer: then the balance was unread, not gone. The sums keep
  both sides, so a period that starts in between has no false growth. Marks of one direction closer than a sixtieth of
  the range are one, and points with a mark survive the thinning.
- **Badges.** They stand in one row above the plot, HTML over the chart, with a dashed line down to a ring on the
  curve. The arrows are the ones wallets use for receiving and sending, in one neutral colour, since red and green mean
  the market here. Badges that would touch become one, with both arrows when money went both ways. Each is a button, so
  its amount can be reached by keyboard and touch.
- **Percentage.** The market's part over the money that was there: the starting value plus each movement weighted by
  the part of the period it was in (the Modified Dietz method). Without movements that is the plain change. When that
  base is not positive, or the loss is larger than it, there is no change from history.

### Estimated changes

Until history reaches 24 hours, 7 or 30 days back, those changes are estimated from prices instead: today's
holdings valued at the prices of that long ago. Each signals run records, per asset it reads candles for, the
change of the daily close over 7 and 30 days (`price_changes`), from the same Binance candles or CoinGecko
closes the heat score uses, and for a Binance market the rolling 24-hour change from Binance's 24-hour ticker of
the same market, one request more. Stablecoins count as flat. Assets with neither, or worth under a dollar across
all accounts, are left out, as are CoinGecko tokens from the 24-hour estimate, and the estimate covers only the
rest. A borrowed asset that got dearer counts against it. With less than half of the portfolio covered, or price
changes older than two days (half a day for the 24-hour one), there is no estimate. The page shows an estimate
with `≈` and a help button saying what it covers and when the change from history takes over. It leaves out
deposits, withdrawals and trades. The change from history leaves out the first two as well.

There is no 90-day change at the top. Estimated that far back, it says how the coins held today did, which reads as
a loss that never happened next to a history of a few weeks. `price_changes.d90` is left from it and is not written.

### Average entry

Positions give each asset the average price of what is held now. No trades are read: it comes from the same walk
over the person's snapshots that the history chart makes, with a failed account carried forward. At each snapshot
the asset's quantity is summed over all of the person's accounts, so coins moved from one account to another
change nothing, and it is priced the way the merged portfolio prices it, from the accounts read in that snapshot
before those carried forward with older prices. Growth is a purchase at that price, and a fall is a sale at the
average, which leaves the average as it was: the moving-average cost method. Growth without a price waits for the
next snapshot that has one. Stablecoins have no average entry, and neither has an asset only borrowed or no longer
held.

Quantities also jump without a trade. A withdrawal leaves the exchange before it reaches the wallet, positions in
protocols come from Zerion's earlier answer for hours after the tokens left the wallet (see How often), and an
Earn wallet that could not be read is missing for an update. Taken as they come, each would sell at the average
and buy back at the market. So a change undone within a day cancels out: coins that come back within a day of
leaving return at the average they left at, and coins that leave within a day of arriving take their own price
with them, latest first. A change that stays for a day is a trade. A sale and a purchase back within a day
therefore keep the old average.

What an account held when it was added counts at the price of its first read, so the average is exact only for
what was bought since. The quantity of an asset held through wrappers is a sum (see Assets and categories), so
swapping ETH for wstETH reads as a small sale and swapping back as a small purchase. `/api/portfolio` walks every
snapshot of the person each time it is asked, as `/api/history` does.

The average entry is the fallback of the average cost below: Positions show it, marked `≈`, for an asset with no
priced trade record.

### Average cost

Positions give each asset the average price paid for what is held now, from real records: trades, transfers,
conversions and records added by hand. EVM and Solana wallets are read through Zerion's transactions, TON wallets
through TonAPI's events, Hedera accounts through the mirror node's transactions, and Bybit through its execution,
deposit, withdrawal and convert history. Other accounts are not read yet.

- **Method.** Moving average cost, as for the average entry. A purchase moves the average by its quantity. A sale
  or a send takes coins out at the current average and leaves it unchanged.
- **Swaps into the same asset.** A trade whose two sides resolve to one asset, such as ETH into aEthWETH on an Aave
  deposit, ETH into WETH, or back, is neutral: it neither sells nor buys.
- **Unknown prices.** A record without a price counts in the quantity but not in the average. The share of held
  coins that has a priced record is shown next to the average.
- **Moves between own accounts.** A send and a receive of the same asset within a day and within 2% in quantity
  pair up and are neutral. Both wallets of such a move report the same transaction under the same external id,
  so a record is unique per account as well, and each wallet keeps its own side.
- **Coins without a record.** Holdings beyond what the records explain are shown in the dialog as held without a
  record, with a field to set their price. Setting it adds an `opening` record dated now. While any of the
  person's accounts is still being read for the first time, the field is not offered: the records that explain
  those coins may still arrive, and a price set meanwhile would count them twice. A history read in full once
  stays so, whatever a later pass reaches. An account whose reading failed on its last pass does not hold the
  field back, since it may never get further: the dialog names it, as records may be missing.
- **Edits.** Any record can be left out of the average or repriced. A repriced synced record keeps the source
  price, and the price can be reset to it. Records added by hand can be removed; synced ones cannot, because the
  next sync would bring them back.
- **Links.** A record from a wallet links to its transaction on the chain's explorer: Solscan for Solana,
  Tonviewer for TON, HashScan for Hedera. Exchange records have no public transaction and no link. A chain missing
  from `src/domain/explorers.ts` shows no link.
- **Privacy.** The average and the records are attached only in `/api/portfolio`. The board and shared links go
  through `portfolioView` without them.

Records are read once a day, when no balance update is running, for everyone; the first check is two minutes after
start. **Read trades now** in the dialog reads the person's own accounts on demand, at most once an hour. The
request is answered once those accounts are read, and the dialog redraws then, so the page polls nothing. A press
while a sync is reading the person's accounts follows it instead of starting another, and a sync of other people's
accounts is waited out first. The redraw waits while a field in the dialog has focus. Each reader returns what it
found together with the cursor it reached, and when a page fails it returns the pages before it with the cursor at
the failed page and the error, so the next sync carries on from there and nothing paid for is read twice. The sync
saves records and cursor per stream, keeps the time of the last good sync on a failure, and skips an account
removed while it was being read.

- **Zerion** gets a twentieth of its daily allowance for the daily sync and a hundredth, all presses together, for
  manual syncs; the manual share spent is kept in `settings` per UTC day. Within a share every wallet gets at
  least two pages. When that would exceed the share, the wallets least recently synced get their pages and the
  rest wait for the next day, so the sync never eats into the 90% that balance updates plan with. A long history
  is read over several days; the cursor carries on. Later passes ask for transactions since an hour before the
  newest one seen. Solana wallets share it with EVM wallets.
- **Bybit** is read in 7-day windows from two years back, deposits and withdrawals in 30-day windows. Older trades
  need a record by hand. Fees are folded into a trade only when they are paid in the coin received. Once caught up,
  trades are read again from ten minutes back and transfers from three days back. A withdrawal still pending holds
  the transfer cursor at its creation time until it settles, and a pending deposit, whose row has no creation
  time, at the start of its window, since a pending row is not recorded. A row pending for over 30 days stops
  holding it. A deposit counts once credited (status 3 or 10012) or kept after a rollback review (70012).
- **TonAPI** events are asked with `subject_only`, and a transfer counts only when the wallet is its recipient or
  sender, not both; a payment between two other parties inside a trace is left out. An event still in progress is
  skipped, and the cursor stays below it so it is read once it completes. Prices come from the rate chart, nearest
  of 200 points over the span of the events. Stablecoins count at a dollar. A token TonAPI has no chart for stays
  without a price until one is set.
- **Hedera** transactions come from the public mirror node, 100 a page, newest first until the start, then only
  those after the newest seen. A transaction and its child records, as in a swap through a contract, make one set
  of records: a trade when the account both gave and got something. The fee the account paid is taken out of its
  HBAR, so a token transfer leaves no HBAR record, and less than 0.0001 HBAR, which spam sends to many accounts,
  is left out. A staking reward paid out with a transaction is a reward record of its own. Tokens SaucerSwap has
  not vetted are left out, as in the balance. Prices are SaucerSwap's daily average, HBAR through WHBAR, from the
  day nearest the record within two days; USDC and USDT count at a dollar. SaucerSwap has HBAR prices from early
  2023, so older records stay without a price until one is set.

Zerion's gas fees are not counted. Binance, OKX, Gate and BingX are not read: adding one is a new `LotStream` in
`src/sources/` and a case in `streamsFor` in `src/services/lot-sync.ts`.

| Route                        | Use                                                                       |
| ---------------------------- | ------------------------------------------------------------------------- |
| `GET /api/assets/:key/lots`  | Records of one asset, the average, coins without a record                 |
| `POST /api/assets/:key/lots` | Add a record by hand, or price coins without a record (`kind: "opening"`) |
| `PATCH /api/lots/:id`        | `skipped`, `price` (null resets to the source), `note`                    |
| `DELETE /api/lots/:id`       | Remove a record added by hand                                             |
| `GET /api/lots/sync`         | Sync state of the person's own accounts                                   |
| `POST /api/lots/sync`        | Read the person's own accounts now, answered once they are read           |

## Sources

### Exchanges

Binance, Bybit, OKX, Gate and BingX are added on the page (Add wallet or exchange, Exchange) with an API key and
its secret, and for OKX the passphrase chosen with the key. Each has a client in `sources` with the same shape: check a key,
read the balances, ping the public API. `services/exchanges.ts` maps each kind to its client, with whether it
needs a passphrase and the words for a read-only key on that exchange. `domain/exchange.ts` holds what they
share: the list of exchanges, pricing a balance from spot tickers, and turning balances into holdings.

Before anything is saved, the key's permissions are read from the exchange: a key that can trade, transfer or
withdraw is refused with the permissions named. A key need not be bound to an IP address, and the dialog asks for
none on Binance, OKX and BingX. Bybit and Gate turn off an unbound key, after three months and 90 days, so for them the
dialog shows this server's address with a copy button, and adding an unbound key warns that it will stop. Which
exchanges these are comes from `ipRequired` in `services/exchanges.ts`, sent to the page in `/api/portfolio`, so
the dialog and the warning say the same.

The address is the IPv4 record of `domain`, resolved by the server (`server/address.ts`), kept for an hour and
sent as `serverAddress`. It is the address exchanges see for a server on a VPS or behind a home router alike.
On localhost there is none, since the domain then names another machine, and the dialog asks for the public
address of the server instead.

Several accounts on one exchange can be added; the same key twice cannot. Removing an exchange removes
its history and its stored key. The page only ever sees the last four characters of a key. The key, the secret,
the passphrase and the API host the key belongs to are sealed together.

A key that expired, or was turned off on the exchange, is replaced from the Accounts view instead
(`PUT /api/accounts/:id/key`): the new key goes through the same checks as an added one, takes the old one's
place with its own host, and the account is read on its own straight away, like a new one. The account keeps its
id, so its history stays. No exchange is asked which account a key belongs to, so the dialog asks for a key of the
same account, and a key of another one would join its history to this one's. A key that another of the person's
accounts already uses is refused.

Every wallet of an exchange is read separately, and a wallet the account never opened, or the key may not read,
answers with an error that must not hide the wallets that work: it becomes a warning. The main trading wallet
is the exception, since without it the account says nothing useful, and its failure fails the account. A
balance is priced from the exchange's own spot tickers, through USDT or the nearest liquid quote; where there
is no market, the USD value the exchange reports for that balance is used. A negative balance is a loan. Each
exchange's own valuation of the whole account is kept as a cross-check, and `npm run collect` prints it next to
the collected sum.

### Binance

The key's permissions come from `/sapi/v1/account/apiRestrictions`.

The key must be read-only; the deploy check fails if it can trade or withdraw. Public endpoints in the check also
reveal whether Binance blocks the server's region. The check pings Binance even without a key, since the heat
signals read its public market data.

Fiat and some stablecoins are quoted the other way round (USDTTRY) and are inverted.

A flexible Earn position also appears in Spot as a receipt token, `LD` plus the asset (`LDUSDT`). The prefix
alone proves nothing, since LDO is a real token, so a balance counts as a receipt only when Earn lists that
asset, or, if Earn could not be read, when the token has no market of its own.

Futures are counted at margin balance: wallet balance plus unrealised PnL, per collateral asset. The cross-check
is `/sapi/v1/asset/wallet/balance` in USDT.

That list of wallets is read before Cross Margin and the two futures wallets, and one it shows at zero is not
asked for. An account that never opened futures would otherwise warn on every update, since Binance answers
-2015 there, the same code as for a wrong key. A wallet missing from the list is asked for, and so is every one
when the list cannot be read. Futures also answer -2015 to a key made before the futures account was opened,
while the same key reads Spot, so for futures with money in them that answer becomes a warning to make a new key.

### Bybit

Bybit runs separate sites for some countries (Turkey, Kazakhstan, Georgia, UAE, Indonesia), each with its own
API host, and a key works only on the host of the site that issued it. Any other host answers `retCode` 10003,
API key is invalid, with HTTP 200, as Bybit reports most errors. So a new key is checked on all of them at once
(`/v5/user/query-api`), and the host that knows it is kept with the key. If none does, a reason one of them gave
(wrong secret 10004, IP not allowed 10010, clock off 10002) is shown, and otherwise that the key was refused.
Bybit EU's API is open only to broker apps and is not tried.

A key is read-only when `readOnly` is 1. Its `permissions` list what it may read even then, so they are named
only for a read-write key. A key bound to no IP address (`ips` empty or `*`) expires after three months.

The Unified Trading Account (`/v5/account/wallet-balance`, `UNIFIED`) holds spot and derivatives together. Each
coin is counted at its equity: wallet balance minus spot borrowing plus unrealised PnL, so a borrowed coin goes
negative. Funding (`/v5/asset/transfer/query-account-coins-balance`, `FUND`) and Earn (`/v5/earn/position`,
flexible savings and on-chain) are optional, since they need boxes ticked on the key. Classic
accounts, which Bybit has moved to the Unified Trading Account, are not read. The cross-check is
`/v5/asset/asset-overview`, which covers every account type including bots and copy trading, and which Bybit
answers only on the global host.

### OKX

OKX signs with the key, the secret and a passphrase chosen when the key was made. EEA and US accounts use their
own API domains (`eea.okx.com`, `us.okx.com`), and a key works only on its own. A domain that does not know a key answers HTTP 401, code 50119, API key doesn't exist. As with Bybit, a new key is checked on all three at once
(`/api/v5/account/config`), the domain that knows it is kept, and a known reason is shown when none does: wrong
passphrase 50105, wrong secret 50113, IP not allowed 50110, clock off 50102.

`perm` lists `read_only`, `trade` and `withdraw`, and anything past `read_only` refuses the key. `ip` is empty when
the key is bound to no address.

The trading account (`/api/v5/account/balance`) gives each currency's equity, negative when borrowed. Funding
(`/api/v5/asset/balances`), Simple Earn (`/api/v5/finance/savings/balance`) and on-chain Earn
(`/api/v5/finance/staking-defi/orders-active`, the invested amounts) are optional. ETH and SOL staking are not
read separately: their receipts, BETH and OKSOL, sit in the trading and funding accounts already. The
cross-check is `/api/v5/asset/asset-valuation` in USD. Spot instruments are named `BTC-USDT` and are looked up
without the hyphen, like the other exchanges' tickers.

### Gate

Gate signs with HMAC-SHA512 over the method, the path with `/api/v4`, the query, the SHA-512 of the (empty) body
and the time in seconds, each on its own line. Errors come as a non-2xx status with a `label`: `INVALID_KEY`,
`INVALID_SIGNATURE`, `IP_FORBIDDEN`, `REQUEST_EXPIRED` for a clock that is off. Only the global host,
`api.gateio.ws`, is used.

No endpoint describes the key that calls it. `/account/main_keys` lists every key of the main account with its
permissions (`perms`, each `read_only` or not) and IP whitelist, the key masked as `c5dcfbf1f3a7*****`; the
added key is the one whose visible characters match. A permission that is not read-only refuses the key. A key
that is not in that list, a sub-account's key or one without read access to account information, cannot be
checked and is refused, since saying nothing about a key that can withdraw would be worse.

Gate accounts are either classic or unified (`/unified/accounts`, `mode`). In single-currency, multi-currency
and portfolio mode, spot and USDT perpetuals are one account: each currency is counted at its equity, which is
the balance less what is borrowed plus the futures' unrealised PnL, and its isolated futures margin
(`iso_balance`) is added, since equity is cross only. Simple Earn lent as margin (`use_funding`, `funding` per
currency) is part of that equity and also listed in Earn, so it is taken out of the unified balance. A classic
account, or one whose key may not read the unified account, is read as Spot (`/spot/accounts`) and USDT
perpetuals at their balance plus unrealised PnL (`/futures/usdt/accounts`). BTC-settled perpetuals are read in
both cases. An account that never opened futures answers `USER_NOT_FOUND`, which means nothing there, not a
failure.

Earn is Simple Earn (`/earn/uni/lends`), fixed-term orders still held (`/earn/fixed-term/user/lend`, status 1)
and staking (`/earn/staking/assets`), all optional. Staking of the voucher kind (type 0) hands out a token that
sits in Spot already, like OKX's BETH, so it is not read again; a position staking several coins at once is
named in a warning. Margin, delivery futures, options and bots are not read. The cross-check,
`/wallet/total_balance` in USDT, covers them, so a gap shows in `npm run collect`. Spot pairs are named
`BTC_USDT` and are looked up without the underscore.

### BingX

BingX signs with HMAC-SHA256 over the query string, its parameters in ASCII order, and the signature goes last
in the query as `signature`, with the key in the `X-BX-APIKEY` header. Every read takes no parameter of its own,
so the query is only the time in milliseconds. Answers are wrapped as `{code, msg, data}`, except the key's
permissions, which come bare, so an answer without `code` is the data itself. Errors come with HTTP 200 and a
`code`: 100413 an unknown key, 100001 a wrong secret, 100419 an IP address the key does not allow, 100421 a clock
that is off. Only the main host, `open-api.bingx.com`, is used.

The key describes itself (`/openApi/v1/account/apiPermissions`): `permissions` lists numbers, 2 for Read, and any
other (1 spot trading, 3 futures trading, 4 transfers, 5 withdrawals, 7 sub-account transfers) refuses the key.
An answer without that list refuses the key too, since it cannot be checked. `ipAddresses` is empty when the key
is bound to no address. BingX deletes an unbound key only when it can trade or transfer and has not been used for
14 days, so a read-only key is not asked for an address.

BingX keeps separate accounts, each read on its own: Spot (`/openApi/spot/v1/account/balance`), the main one,
Funding (`/openApi/fund/v1/account/balance`, its list named `assets`, though the documentation says `balances`),
USDT and USDC perpetuals (`/openApi/swap/v3/user/balance`) and coin-margined perpetuals
(`/openApi/cswap/v1/user/balance`), both counted at their equity, which includes unrealised PnL, and Standard
Futures (`/openApi/contract/v1/balance`), counted at the balance plus cross unrealised PnL. There is no API for
Earn, copy trading or grid bots. The cross-check is the asset overview (`/openApi/account/v1/allAccountBalance`),
which values every account in USDT, and an account it lists that is not read, worth a dollar or more, is named
in a warning with its value. Spot pairs are named `BTC-USDT` and are looked up without the hyphen.

### Zerion

Zerion's key reports its allowance in response headers (`ratelimit-org-*`): a few requests a second (3 on the free
Developer plan), a
daily allowance, and a quarter of it for reads of positions in protocols (`only_complex` or `no_filter`).
When that quarter is used up, those reads return 429 while plain reads keep working. Zerion may also refuse
repeated requests for the same wallet in a short time.

To stay inside it:

- Plain tokens (`only_simple`) and positions in protocols (`only_complex`) are separate requests, each kept
  per wallet in the `zerion_cache` table. Plain tokens are reused for 10 minutes and positions in protocols for
  the interval planned above (see How often), so a restart costs nothing.
- Requests are at least 0.35 seconds apart, under the free plan's 3 a second. A key that allows fewer answers 429:
  from the first one on, requests are at least 1.1 seconds apart for an hour, then fast again. A 429 is retried
  after 2, 5 and 10 seconds. A read of positions
  in protocols refused twice in a row is the quarter being used up, not a burst, so no more such reads are
  sent until the daily allowance renews (at least an hour).
- Nothing is sent while the day is down to its last 5 requests, so a manual update late in the day still has
  room once it renews.
- When Zerion refuses, the last answer is used and the account carries a warning saying how old it is. If
  nothing was kept yet, positions in protocols are left out with a warning, and plain tokens fail the account.
- `npm run check`, which every deploy runs, checks every stored exchange key and reads its balances, and spends one
  request on the chain list instead of reading wallets, and prints the allowance left. The chain list for logos and
  names is fetched once a week.

Zerion reports only plain tokens and staking for Solana, so Solana wallets make one request.

Tokens Zerion cannot price are almost always airdropped spam: they are counted in the warnings, not listed.

A lending deposit shows up twice: as the position in the protocol and as the receipt token the protocol
handed out (`aEthWETH` for WETH lent on Aave). The receipt is dropped when the deposit it stands for is
listed on the same chain; a receipt without a listed deposit is kept, so the money is counted either way.

### Lighter

Lighter is a perpetuals exchange on its own rollup. Its public API finds the account of an EVM address
without a key. There are two separate exchanges: the main one, funded from Ethereum with USDC, and one on
Robinhood Chain with USDG. An address that never used one answers with code 21100, which means no account,
not a failure.

Each account becomes one holding worth its equity (collateral plus unrealised PnL), in the stablecoin that
backs it and of type futures, the same way Binance futures wallets are counted. Open positions are not
shown separately and are not exposure in the portfolio: only the equity counts.

### Aster

Aster is a perpetuals and spot exchange on its own chain, opened with an EVM wallet. Its RPC
(`aster_getBalance` at `tapi.asterdex.com/info`) answers for any address without a key, but only when the
account's privacy mode is off (`accountPrivacy: "disabled"`). With privacy on it answers with no balances,
so a private account adds nothing and does not warn. An address that never opened an account answers with
JSON-RPC error -32603, "The account does not exist, please open a futures account". That code is the generic
internal error, so the message is what tells it apart: it means no account, like Lighter's 21100, and any
other error fails the read. Reading a private account would need an API wallet and EIP-712 signatures, which
Stashboard does not do.

Futures collateral is kept per asset (USDT, ASTER and others) as holdings of type futures, with the unrealised
PnL of open perpetuals added to USDT, so the account counts at its equity like Lighter. Spot balances are
wallet holdings and staked ASTER is staked, all on chain `aster` under protocol `Aster`. Prices come from
Aster's own public tickers, spot first and futures only for what spot does not list, through USDT or another
dollar quote (`RTXUSD1` via `USD1USDT`), because a futures ticker can stand for a different asset than the
spot token of the same name. An asset with no price is counted in a warning. Zerion has not been seen to list
Aster deposits, so nothing of Zerion's is dropped for it.

### TonAPI

Anyone can send any jetton to any wallet, so only whitelisted jettons count; the rest is mostly spam. TonAPI
answers without a key at a much lower rate, which is not enough for scheduled collection.

A wallet costs two requests, its balance and its jettons. The GRAM price is asked only for a wallet that holds
GRAM, and is reused for five minutes, so one run asks it once. Requests are at least 1.1 seconds apart, under
the free tier's one a second, so a run with many TON wallets takes about two seconds per wallet instead of
being refused. A 429 is retried after 2, 5 and 10 seconds, with the wait shown in the wallet's row, and after
that the wallet fails with a plain message: without a key it suggests one.

The native coin was renamed from TON to GRAM in 2026. Exchanges list it as GRAM and halted their TON markets
(Binance's `TONUSDT` stands still at its last price), while TonAPI still calls its rate TON. So the coin is read
as GRAM, and `assets.json` makes TON an alias of GRAM, which also merges history read before. The network keeps
its name: TON wallets and the TON chain are drawn with the TON logo.

TonAPI has no image for the native coin, and a lookup by ticker finds an unrelated token that shares it
(Tokamak Network), so the TON logo is named explicitly.

### Hedera

A Hedera account is added by its ID, `0.0.10985916`, which wallets may show with a checksum after a dash
(`0.0.123-vfmkw`, HIP-15). The checksum is checked against mainnet and dropped, so both spellings are one account.
A checksum that does not match is refused with a message saying so, since the dialog, which does not compute it,
already showed the address as Hedera. The account's EVM address would be taken for an EVM wallet and read by
Zerion, which does not cover Hedera.

Balances come from Hedera's public mirror node, without a key: HBAR and the staking reward not yet paid out
(`/api/v1/accounts/{id}`), and the tokens with their decimals, page by page (`/api/v1/accounts/{id}/tokens`).
Staked HBAR stays in the balance on Hedera, so only that reward is added, as a reward. An ID the mirror node does
not know answers 404, and a deleted account answers with `deleted: true` and no balance: both fail the account with
a plain message, so a deleted account does not pass for an empty one.

An account with free automatic associations takes any token anyone sends, so, as on TON, only vetted tokens count:
those SaucerSwap's public token list (`api.saucerswap.finance/tokens`) marks `dueDiligenceComplete`, about fifty.
The same list gives every price, HBAR's under the ID `0.0.0`, which is taken whether or not it is marked, since
HBAR is no token anyone can send. The list is about 400 KB and reused for five minutes, so a run asks for it once.
SaucerSwap calls its wrapped HBAR HBAR too, so such a token is read as WHBAR, which `assets.json` makes an alias of
HBAR. Bridged tokens named with `[hts]` keep their names, since they trade far below the coins they stand for.

Each token's ID is kept as its contract, and CoinGecko takes Hedera IDs as they are on its `hedera-hashgraph`
platform, so a Hedera token without a Binance market gets heat. Contracts are kept by symbol, and the vetted list
has symbols that two tokens share, such as HCHF, whose older token trades at a third of the newer one: such a
symbol names no contract, so heat is never read from the other token. No logo is named: SaucerSwap's image for USDC
would take turns with Zerion's on every update, and CoinGecko finds the right one by ticker for HBAR and the
vetted tokens.

### Market data and Fear & Greed

Candles include the one still in progress. Funding is averaged over the last three days and expressed per 8
hours; summing first makes it independent of the contract's funding interval (8, 4 or 1 hours). Open
interest change is measured in contracts over seven days; some contracts have no history, which is a missing
reading rather than a failure.

The Fear & Greed index changes once a day. It is kept for six hours and then served stale while a fresh copy is
fetched in the background, so the dashboard never waits on alternative.me. With nothing kept yet (just after a
start, which also warms it), the dashboard waits at most 1.5 seconds and shows the index on its next refresh.

## Assets and categories

The resolver turns a symbol as a source spells it into a canonical asset:

1. Tokenized stocks are recognised by suffix: `NVDAx`, `NVDAB` and `NVDAon` are NVDA.
2. An Aave deposit receipt is the token that was lent: the market prefix (`aEth`, `aArb`, `aBas`, …) is
   removed, so `aEthWETH` becomes WETH and then ETH.
3. Aliases from `assets.json` are matched by exact spelling first, then in upper case, because wrappers
   differ by case (stETH, cbBTC) and plain tickers do not.

The category is the one chosen by hand on the page, then the one in `assets.json`, then one looked up, and
otherwise "Other". A choice by hand belongs to the person who made it (`user_categories`), so each request
builds a resolver with that person's choices; looked-up categories are shared. Collection, signals, logos and
lookups use the shared resolver, without anyone's choices.

Lookups run after a collection for assets in "Other" worth at least a dollar, at most 25 per run, 2.5 seconds
apart to stay within CoinGecko's free rate. Several coins can share a ticker; the one with the largest market
cap is taken, which is right for anything worth holding and can be corrected by hand. The coin's tags are
mapped in order, first match winning, so the more specific reading comes first: Memes, Stablecoins, Stocks,
L2, L1, DeFi (exchanges, lending, derivatives, staking, launchpads, bridges, oracles, marketplaces, RWA), and
L1 for a smart-contract platform not tagged as a layer outright. A miss is retried after a day; a 429 stops
the run and leaves the rest for the next one.

In the merged portfolio, the quantity of an asset held through different wrappers is a sum and therefore an
approximation (ETH plus wstETH). Its price is that of the canonical symbol when held directly, otherwise
value divided by quantity.

## Signals and heat

The thresholds and weights are in the [user guide](guide.md#heat-score). In addition:

- RSI is Wilder's, the value TradingView shows.
- Tokenized stocks trade on Binance spot with a `B` suffix (NVDAB) and are scored on price action alone,
  since their perpetuals follow a different market. An asset without a spot market takes candles from its
  perpetual.
- Rising open interest counts as leverage piling in only while the price rises too; otherwise it reads as
  neutral.
- Stablecoins and assets under a dollar are not scored. One asset failing does not stop the rest.
- A token without a Binance market is scored from CoinGecko's daily prices of its contract. Zerion names the
  contract of each token on the chain it is held on, and the Hedera reader its token ID (`token_contracts`). The
  contract of the largest holding is asked first, so a ticker shared by unrelated coins does not mix them up.
  Chains are mapped to CoinGecko's platforms by a fixed list; a token on another chain, or held only on an
  exchange, has no score.
- Those prices are fetched apart from the signals run, after each update, a few tokens at a time so that all of
  them are fetched once over a day: the batch is the number of such tokens times the update interval, divided by
  a day. A token never fetched goes first, then the one fetched longest ago, once its history is a day old. A
  history is a year of closes at midnight UTC (`price_histories`), each the close of the day before. The signals
  run adds the asset's latest price as today's close and makes weekly closes from the last close before each
  Monday, so it asks CoinGecko nothing. Until the history is fetched again, a day since its last close is folded
  into today's. A coin CoinGecko does not know is asked again a day later; a 429 stops
  the batch. The batch waits for the category lookup so the two never ask CoinGecko at once.
- A token whose history arrives for the first time is scored right after the batch, on its own, the way a new
  account's assets are. Otherwise it would wait for the next signals run, up to `schedule.signalsMinutes` later.
  A history fetched again waits for that run, so the batch adds a Binance request only when a token is new.
- A token scored from CoinGecko has RSI and the 200-day average only, and needs two of them, so a score from a
  daily RSI alone is never shown. Its 24-hour change is left out of the estimate below.
- The same daily candles give each asset's price change over 7 and 30 days, kept for the estimated changes
  (see History).
- An asset's overheated episode starts at its first overheated reading after it was last neutral or cold, so a
  score hovering around the overheated line, warm one run and overheated the next, stays one episode instead of
  notifying on every run. A cold episode mirrors it: it starts at the first cold reading after the asset was
  last warm or overheated, so a rise into neutral and back stays one episode. `/api/portfolio` gives each
  overheated or cold asset the start of its episode (`since`) and whether this person dismissed that episode.
  Dismissing (`POST /api/heat/dismiss` with asset names) records the episode start per person in `heat_seen`,
  so the notice stays gone on every device until a new episode begins. Only assets overheated or cold at that
  moment are recorded. One row per asset is enough: an asset is in one episode at a time, and a dismissed cold
  spell has another start than the overheating that follows it.

## Logos

Sources name a logo URL for what they return; the server downloads each image once, stores it in
`DATA_DIR/logos` and serves it from its own address. The browser never asks a third party, so nobody outside
learns what the portfolio holds, and the repository ships no brand assets.

For each wanted logo the candidates are: the address its source named, then CoinGecko by symbol (a tokenized
stock by its wrapper ticker, `NVDAx`), then the logo of a wrapper (WETH's for ETH). Hosts often label images
as generic binary data, so an image is recognised by its first bytes (PNG, JPEG, GIF, WebP, SVG) and must be
under 512 KB. A download has 8 seconds and one retry; a failure is retried six hours later. Six run at a time.

When a source names a different address for a logo, the stored image is dropped and fetched again. The
address on record stays the one the source named even when a fallback supplied the image, so the same hint
arriving again is not taken for a new one. The page asks for each logo under a version that changes with the
image, because browsers keep logos for a week. Logos are served with a sandbox policy, so even an SVG opened
directly cannot run anything.

Exchanges are drawn with their own logo. No exchange API names one, so it comes from CoinGecko's list of exchanges,
one request for all of them, by CoinGecko's id (`binance`, `bybit_spot`, `okex`, `gate`, `bingx`). Until it is
stored, Binance falls back to BNB, OKX to OKB, Gate to GT, and Bybit and BingX, which have no coin of their own, to
their initials. Wallets are drawn
with their native coin: EVM with ETH, Solana with SOL, TON with TON, Hedera with HBAR.

The logos the add dialog shows are wanted whatever the portfolio holds: the native coins, the exchanges and the
chains a pasted EVM or Solana address is read on (Ethereum, Base, Arbitrum, BNB Chain, Optimism, Polygon, Solana).
Chain logos come from Zerion's chain list, so without a Zerion key the dialog shows the ones it can draw from a coin
(ETH for Ethereum, BNB for BNB Chain) and leaves the rest out rather than show initials. Interface icons come from
Lucide. The server builds one sprite with only the icons the pages use and puts it at the start of every page it
serves, so an icon is a reference within the page (`<use href="#name">`) and never waits for the network. The sprite
used to be a file of its own, `/icons.svg`, served with `no-cache`: WebKit, which every browser on an iPhone uses,
checked it with the server again whenever icons were drawn anew, and the icons were blank until the answer came.
`test/server/static.test.ts` checks that every icon the pages name is in the sprite.

## Sharing

The share card is drawn on a canvas in the browser, 1200 wide at twice that resolution, from the same
groups the allocation strip shows, grouped by any dimension. Its height follows the legend, so a card of three
groups is shorter than one of nine and has no empty band at the bottom. The logo, the font and every token logo come
from this origin, so the canvas stays exportable. It can be copied as an image (the clipboard gets the image
as a pending promise, which Safari requires), downloaded, or handed to the system share sheet where the
browser can share files.

With amounts, the card and the link lead with the net worth, the figure the dashboard shows, and the groups
add up to it (see Allocation under The page). When something is borrowed, a line under the net worth gives
what is held and what is borrowed.

A link is a snapshot, frozen when it is made. The page sends the groups; the server checks and caps them
(a title of 80 characters, at most 12 rows, shares as finite numbers, colours as `#rrggbb`, logos only of a
known kind) and keeps amounts only when they were asked for, whatever else the request carries. The token is
16 random bytes in base64url. A link belongs to the person who made it: only they see it in their settings
panel and can turn it off. It lasts 1, 7 or 30 days, and expired links are deleted the next time a list is
read.

Without a session, only this is served: the page at `/s/<token>`, its data at `/api/shared/<token>`, logos
at `/s/<token>/logo/<kind>/<key>` for logos that link's rows name, and the files that page needs (its own script and
stylesheet, the common ones, the logo and the font). A dead link answers 404 with a plain message.

## Board

The board is a short table of the portfolios of everyone on the server, largest first: the place, a made-up
name, the five largest holdings, how many wallets and exchanges, and the net worth. Loans are not holdings
there. The answer carries the logos of those holdings, which the page adds to its own. Everyone is on it until they leave (`on_board` in `users`,
the switch in Settings or _Join the board_ in the view). Leaving works both ways: whoever is not on the board
does not see it, only their own row.

The name links to `/board/<key>`, the dashboard page itself, served with `data-viewing` on `<body>`. The page
then reads `/api/board/<key>/portfolio` and `/api/board/<key>/history` instead of `/api/portfolio` and
`/api/history` (`apiBase` in `state.js`), and shows a line with the way back, the name and the place. The answer is the
owner's own view with every account renamed after its kind and numbered when there are several (`Binance`,
`Solana wallet 2`), its id replaced by a negative number, and its address, errors and warnings left out.
Settings, updating, adding accounts, sharing, notices, the Accounts tab and choosing categories are off. The
open view is not remembered, so going back opens the list again.

The key is 8 random characters kept in `users.board_key`, and the name a Grand Theft Auto character
(`domain/board.ts`, 57 of them, then with a number) drawn at random and kept in `users.board_name`. Both are
made the first time the board is built, so neither says anything about who joined when. The admin sees
everyone's real name instead, since they can read the database anyway. Ties in net worth are ordered by name. A
key that is not on the board, or not visible to this person, answers 404 like a key that does not exist.

Nothing on the board can change anyone's data. The board's own routes only read, and every route that changes
something works on the signed-in person (`request.userId`), never on a key: renaming or removing an account,
choosing a category, dismissing heat, preferences and links. An account id seen on the board is negative and
matches nothing. `test/server/access.test.ts` tries each of these while looking through someone else's
portfolio and checks that theirs stays as it was.

The board opens at three portfolios. With two, each would know whose the other one is. Until then the answer
holds only the person's own row, whose link shows how others see them. A person without accounts is not
listed. The tab shows when anyone else is on the board.

## Notifications

A person can have a phone or a browser told when something on their dashboard needs a look, without the page
open. It is Web Push, sent by the server itself: no third-party service and no new dependency.

- **What is sent.** After every full update, for each person with a device subscribed, the server builds their
  dashboard and collects what the notices on the page would show: holdings worth a dollar or more that turned
  overheated or cold and were not dismissed, and accounts out of date for longer than two scheduled updates (one
  failed read is often a source's hiccup). Each item has a topic and the start of its episode: `overheated:BONK`
  with the time the episode started, the same as on the page, or `account:12` with its last good read. An item
  is sent when its topic is new or its start has changed, and the pair is kept in `notified`, so an episode is
  told once, a dip into warm and back is not news, and an account that recovers and fails again is. All of one
  kind go in one message, overheated, cold and accounts, each with a `tag` so a newer one replaces the older on
  the device. Turning notifications on records what is already true, so the first update after does not repeat
  the notices on the page. The texts are the page's: names, heat, share of the portfolio, the account's error,
  never an amount.
- **Protocol.** `sources/webpush.ts` encrypts the message as RFC 8291 says (`aes128gcm`, an ECDH key per message,
  one record), checked by a test against the RFC's own example byte for byte, and signs a VAPID JWT (RFC 8292,
  ES256) for the push service's origin, valid 12 hours, with `https://<domain>` as the contact. The server's
  VAPID key pair is made on first use and kept in `settings` sealed with `secret.key`. If it cannot be unsealed,
  after a restore without the key, a new pair is made and every subscription is dropped, since they belong to the
  old one. A push service answering 404 or 410 means the device let go of the subscription, and it is deleted.
- **Which services.** A subscription names the URL its browser's push service gave it, and the server will post to
  it, so it is accepted only over HTTPS on the push services of browsers: `fcm.googleapis.com` (Chrome, Edge on
  Android, Brave, Opera), `push.apple.com` (Safari), `push.services.mozilla.com` (Firefox) and
  `notify.windows.com` (Edge). Anything else could point the server at itself or its network. A device is
  welcomed with one message when it subscribes, and if that fails nothing is kept.
- **The page.** Settings has _Notify me on this device_. Turning it on asks the browser's permission, registers
  `/sw.js` and subscribes with the server's public key, which `/api/portfolio` carries as `pushKey`. A subscription
  made for an older key is replaced. The service worker only shows a message and, when it is tapped, focuses an
  open dashboard or opens one: it has no fetch handler and caches nothing. It is served from the root so its
  scope is the whole site. Safari on an iPhone offers Web Push only to a site on the home screen, so there the
  switch says to add it first. Signing out unsubscribes the device, and a reset sign-in drops every device of
  that person. A browser that never answers the subscription is given 20 seconds.

## Projects

Everyone can follow their own bots and services, which report to `POST /api/projects/:id/report` with a bearer token.
A person adds theirs on the page. Reports are pushed rather than pulled so that taking over Stashboard gives no way into the projects.

- **Access.** The report route needs no session, only the project's token, checked by its SHA-256 digest. A body is at most 16 KB and `domain/projects.ts` keeps only the fields it knows. Each person
  reads only their own projects and logos, and the admin does not see anyone else's. The list never carries a token.
- **Adding one.** `projects` holds the token's hash, which opens the report route, and the token sealed with the vault
  key, so its owner can copy the instructions again from `/api/projects/:id/token`. An id is `p-` and 16 random
  characters. Projects listed in `config.json` become the admin's at start, with their id, token, share and logo, so
  nothing changes for the projects themselves. The ids moved in are remembered in `settings`, so one changed or removed on
  the page does not come back, and later changes to its entry in the file have no effect. A person has at most 20. Removing a project, or the person, removes its report and logo.
- **Instructions.** `public/dashboard/project-guide.js` writes the text a person pastes into a coding agent: the
  address, the token, every field, when to send and how to check. Participants of one project are not linked here: each
  has their own entry and token, and the project reports to all of them. So the text asks for one list of
  recipients from the start, and never to replace an entry, which would silence someone else's. It also asks for `own`
  as the joint part of all participants, since each one's share is applied here. A change to `domain/projects.ts` has to be made there
  too.
- **What is kept.** `project_reports` holds the last report of each project, when it came, since when it has had a
  problem and the alert that was sent. There is no history. A stored report is read through the same parser, so a
  figure added since reads as empty until the project sends it.
- **Alerts.** `server/project-watch.ts` checks every 30 seconds. Silence and a lasting problem both count after five
  minutes, so a restart or a reconnect is not news. Silence is counted only once Stashboard itself has been up that
  long. The admin's alerts go to Telegram when it is set up. Otherwise, and for everyone else, they are notifications on
  the owner's devices, and a project whose owner has none is not watched. An alert is noted after it was delivered, so a failed one is tried again, and a project is called back only on a
  fresh report without a problem.
- **Logos.** A project's logo is the image named as `logo` in `config.json`, else the one in its report, else the icon
  of its site. The site is opened only for the admin's projects: a link a friend typed must not make the server open
  anything. A report carries the image itself as a data URI, not an address, so a project cannot make the server
  open anything, and a site behind a password needs no exception. It is written only when it changed, and one that is
  not an image is ignored, since the health in the report matters more. For the site, `services/project-logos.ts`
  opens `url` and takes the sharpest icon the page names, then the usual places (`/apple-touch-icon.png`,
  `/favicon.svg`, `/favicon.ico`), asks again after a week, or after six hours when none was found, and keeps the old
  one while the site is down. A project's logo is served only to the person it belongs to.
- **On a phone** the table becomes a list by styles alone: the name and status across the screen, the three periods side
  by side, the capital on its own line. The column names come from `data-label` on the cells.
- **Figures.** `own` is the participants' joint part and `total` the whole project, with clients. The page shows `own` first and
  `total` under it when they differ, and falls back to `total` when a project has no split. A project run with partners
  has a `share`: `ownedBy` takes that part of `own` (or of `total` without a split) when the page reads
  it, so the stored report stays as it came and a changed share needs no change in the project.

## Telegram mini app

The alerts bot opens the dashboard inside Telegram. There is no second interface: `/telegram` signs the person in and
goes on to the usual page.

- **Who opened it.** Telegram puts signed launch data after `#`. `auth/telegram.ts` checks its HMAC with the bot's
  token and refuses data older than an hour. The signature proves the Telegram account and nothing more, so an account
  nobody linked goes to the sign-in page.
- **Linking.** The sign-in page sends the launch data along with the name, password and code, and only a sign-in that
  passes links the account (`telegram_links`, one per person). The id in `config.json` is not trusted instead: a chat
  id is no secret and says nothing about who may see a portfolio. From then on whoever holds that Telegram account
  gets in without the authenticator, which is the price of opening it in one tap.
- **Unlinking.** Sessions opened from Telegram are marked, so **Disconnect** in Settings removes the link and ends
  them, and leaves browsers signed in. Signing out inside Telegram does the same, or the next launch would sign in
  again. A reset of the sign-in drops the link too.
- **No Telegram script.** Their library would be someone else's code on a page with balances, and the content policy
  refuses it. `common/telegram.js` posts the few events it needs through `TelegramWebviewProxy`: colours, full height,
  no swipe down to close while scrolling, and links that open in the browser.
- **Where it works.** The phone and desktop apps. Telegram in a browser shows mini apps in a frame, and
  `frame-ancestors 'none'` and the `SameSite=Strict` cookie refuse that on purpose.
- **The buttons.** At start the server sets the bot's default menu button, so everyone who opens the bot has it, not
  only the chat in `config.json`. A stranger who finds the bot learns the address and gets the same sign-in page as in a browser. A
  button set for one chat hides the default, so the one earlier versions set for that chat is cleared. Alerts carry a
  button that opens Projects, which Telegram allows in a private chat only, so a group gets alerts without it.
- **The short update.** Every three days each linked person gets one silent message of at most two lines: the change
  of the portfolio with deposits and withdrawals left out, as on the page, and the holding that rose and the one that
  fell the most among those worth 1% or more. Like notifications it never has amounts. It goes out between 9:00 and
  18:00 UTC and counts calendar days, so the time of day does not drift. The first comes three days after linking.
  Without a comparison over three days, or a balance read within the last day, it waits rather than say something
  wrong. Someone the bot cannot write to is tried again three days later. `users` holds the switch and the last time.
- **Finding the bot.** The server asks Telegram for the bot's name at start, and only after the menu button is set, so
  the page never links to a bot that cannot open it. The overview ends its side column with the link and Settings
  repeats it, both only until the account is linked. Closing the one in the overview is remembered in that browser.

## Security

- **People.** Each person has a name, a password and an authenticator, and sees only their own accounts,
  history, categories chosen by hand, hidden-amounts setting and shared links. The board is the exception, and
  shows the others only what Board above lists. The session decides whose data a request reads: every query of accounts, snapshots, shares and categories takes the person's id, and an
  account id or link token of someone else answers 404 as if it did not exist. Collection, signals, logos and
  looked-up categories are shared, since they are about markets rather than anyone's holdings; the logo list
  a page gets names only what that person holds, and the board's largest holdings. Names are compared without case or surrounding spaces.
- **The admin** is person 1. They exist from the first start, without a password, and the setup page gives
  them a name, password and authenticator. Only the admin invites, resets and removes people, and cannot be
  removed.
  Removing a person deletes their accounts with their history and keys, sessions, categories and links, after
  copying the database to `backups/stashboard-before-removing-a-person-<time>.db`.
- **Access.** Once the admin has signed up, every page and API call needs a session; only the sign-in, join
  and reset pages and their assets are open. Before that, a server reachable from other machines serves only
  the setup page, and signing up needs the setup code printed in the server log, so a stranger who finds the
  address first cannot claim it. On localhost alone the dashboard is open as the admin's, unless
  `REQUIRE_LOGIN=1`, and nobody can be invited until the admin has signed up.
- **Backup download.** A copy of the database holds every person's balances, history, password hash and
  authenticator secret, which is more than any page shows, even the admin's. So `POST /api/backup` answers only
  the admin, and asks for their password and a fresh authenticator code again, counted by the same attempt
  limits as signing in, so a stolen session alone cannot take everything. A wrong password or code answers 403,
  not 401, which would send the page to the sign-in. With sign-in off, on localhost alone, it asks for nothing,
  since whoever is at that machine can read the file anyway. Exchange secrets in the copy stay sealed: the key
  file is not sent, and is copied off the server by hand once (it never changes).
- **Setup.** The setup code is 12 characters from a 32-character alphabet without look-alikes, about 60
  bits, printed with a `[setup-code]` marker that `deploy.sh` looks for. The password and authenticator
  secret chosen in the first step stay in memory until a code proves the authenticator works; nothing is
  saved before that.
- **Invites.** An invite link is `/join#<token>`, 24 random bytes in base64url. The token is looked up by its
  hash, and kept sealed with the same key as exchange secrets, so the admin can copy a pending link again from
  Settings while a copy of the database alone does not reveal it. Invites made before tokens were sealed have
  only the hash, and their link cannot be shown again. The token sits after `#`, so it never reaches the
  server's log or a `Referer`; the page sends it in the body. A link works once, for 7 days, and the admin can turn it off before it is used. Joining is two
  steps like setup, with nothing saved before a code proves the authenticator works, and the invite is spent
  in the same transaction that adds the person, so two people cannot join on one link. A wrong or used link
  counts as a failed attempt.
- **Resets.** A reset link is `/reset#<token>`, an invite row whose `for_user` names the person, made and kept
  like an invite. A join takes only a row without `for_user` and a reset only a row with it, so neither link
  works on the other page. Each person has at most one: a new one replaces the one before, and removing the
  person removes it. Their old sign-in keeps working until the link is used, so making one locks nobody out.
  Using it is two steps like joining, a new password and then a new authenticator, and the last step, in one
  transaction, spends the link, replaces the password, authenticator secret and last used step, and ends
  every session of that person. Their name, accounts and history stay. The admin has no reset link and
  resets through `npm run auth:reset`.
- **Password.** argon2id with 64 MiB of memory, 3 passes and a 32-byte tag, stored as
  `argon2id$<salt>$<hash>` in base64url.
- **Authenticator.** TOTP per RFC 6238: SHA-1, six digits, 30-second steps, one step of clock drift either
  way. A code is accepted once: a step at or before the person's last accepted one is a replay. That step is
  stored with the person, so a restart does not open a used code again.
- **Attempts.** Five wrong attempts from one address lock it out for 15 minutes. A global limit of 50 caps
  guessing spread over many addresses and is high enough that someone mistyping never trips it. Name,
  password and code are all always checked, an unknown name against a decoy hash so it takes as long, and the
  answer does not say which one failed.
- **Telegram.** A linked Telegram account signs in without a password. See Telegram mini app above.
- **Sessions.** A random token in an `HttpOnly`, `SameSite=Strict` cookie, valid 30 days, tied to one person.
  Only its hash is stored, so a copy of the database cannot be used to sign in.
- **Exchange keys.** Stored sealed with AES-256-GCM. The 32-byte key is `DATA_DIR/secret.key`, created on first
  use with mode 0600; the database and its backups hold only sealed values, so a copy of the database alone does
  not reveal a key. Moving the server needs that file too, or the exchanges have to be added again. A key is
  checked to be read-only before it is stored.
- **Shared links.** See Sharing above for exactly what a link opens without a session. Links carry no
  amounts unless whoever made them adds them, and every logo request is checked against the link's own rows.
- **Requests.** A request that changes something must come from this origin, so a page on another site
  cannot act with a signed-in person's cookie. Behind the reverse proxy, the client address and protocol come from
  its forwarding headers (`TRUST_PROXY=1`).
- **Content.** The content security policy allows scripts only from this origin; inline styles are allowed
  because the chart library styles its tooltip inline. Static files come from a fixed list; nothing is read
  by request path. The page builds every element by hand and never uses `innerHTML`: token names and
  symbols come from public chains and can contain anything.
- **Secrets in errors.** HTTP error text carries only the host and the response body, never the query string
  or headers, which can contain keys and signatures.
- **Addresses.** Full wallet addresses stay on the server; the page gets a shortened form.
- **Shutdown.** On SIGTERM the server closes cleanly, so the database is not cut off mid-write.

## The page

No build step: plain HTML, CSS and ES modules. ECharts and the font are served from `node_modules`.

- **Look.** The palette is a safe: green enamel surfaces, brass (`--amber`) for the one main action, the open view
  and the net worth line, ivory for figures, verdigris (`--teal`) for cold. Tokens are in `common/base.css`: three
  surfaces (`--ink` page, `--surface` panel, `--raised` pressed or floating), `--line` for dividers, `--edge` for
  control outlines, and shared sizes for controls, radii and the header. Panels are for things that stand beside the
  content (accounts, notices, the heat scale, a DeFi protocol), and tables sit on the page itself. The one typeface is
  Commissioner, latin and cyrillic, with tabular figures in tables. Controls are 40 pixels high, 44 on a touch
  screen.
- **Loading, empty and first read.** The page has four states, set on `<body data-state>`:
  - `loading`, before the first answer: only the mark on an empty page, its bars sliding (`common/loader.js`). What a
    person may see, which tabs they have and whether they are the admin all come with that answer, so nothing is drawn
    that would have to be taken away again. The page the bot opens shows the same mark in the same place, so opening
    from Telegram looks like one wait. A first load that fails says why there, with a button to try again;
  - `empty`, with no account yet: the numbers and every tab but Overview and Projects are hidden and an onboarding screen offers _Add a wallet_
    or _Add an exchange_ (each opens the dialog in that mode);
  - `reading`, while the first update of a new setup runs: skeletons stay where balances will go, the line
    next to the view's title names the account being read, and accounts not read yet are not flagged as problems;
  - `ready`.
    The summary and the views fade in when the state changes, except with reduced motion, and skeletons do not
    shimmer then. Past the first read, empty places say when they fill: a 24-hour, 7-day or 30-day change that
    neither history nor prices can give yet shows a dash, and hovering it says when it appears (from
    `historySince` in `/api/portfolio`), the history chart says when the next update
    is due, and the overview says why there are no balances when accounts exist but none could be priced.
- **Core components.** `public/common/ui.js` is the one place controls are built, for the dashboard and the shared
  page alike: `h` (elements, never `innerHTML`), `icon` and `iconButton`, `select` (a listbox that replaces the
  native select: arrow keys, Home, End, Enter, Space and Escape, `aria-activedescendant`, closes on Tab), `help` (a
  question-mark button opening a short explanation with a link to its source) and `segmented`. An option of
  `select` or `segmented` can carry a logo next to its label. Buttons and checkboxes are plain HTML styled by
  `components.css`: `button` for most actions, `button primary` for the one main action of a view or dialog,
  `button danger` for removal, and a `check` label around a checkbox. Popovers use the browser's
  Popover API, are placed under their trigger (or above it when there is no room) by script, and close on
  scroll, resize and when the view changes.
- **Explanations and sources.** Every reading that is not obvious carries a help button: Fear & Greed
  (alternative.me), RSI and the 200-day average (StockCharts ChartSchool), funding (Binance), open interest
  (Wikipedia) and heat (the Signals view). The Signals view opens with the heat scale, its zones and the weight of
  each reading, taken from `heat` in `config.json`.
- **Signals view.** The heat scale doubles as the summary: under each zone, the share of the portfolio in it
  and how many assets. This share (`heldShare`) is of everything held, not of the net worth: with a loan, shares of
  the net worth add up to more than 100%. The zones and _Not scored_ (stablecoins, assets without a market, those
  under a dollar) add up to exactly 100.0%, because the last tenths go to the parts that lost most to rounding. The
  table below, the heat notices and the notifications use the same share. Clicking a zone shows only its assets. Below, one row per
  scored asset with its heat and each reading, hottest first. A reading that is overheated or cold on its own is
  coloured, so the reason for a score is visible without a list of tags.
- **Fear & Greed** is coloured by its band, following alternative.me's: under 25 extreme fear (teal), under 45
  fear, under 56 neutral, under 76 greed (amber), above extreme greed (orange), so it reads like the heat scale.
- **Where an asset is held** lists places worth at least half a cent; the rest are counted in one line.
- **Views** are held by the page and never written to the address or the browser history. Switching the view is plain
  DOM work, and the open view is kept in `sessionStorage`, so it survives a reload of the tab (and the reload after a
  deploy) without touching the URL. A hash in the address is ignored. The page used to mirror the view into the hash
  with `history.replaceState`. That is a same-document navigation, and Chromium takes a picture of the page as it was
  just before it. Arc then showed that picture whenever the page sat still: a second or two after a click the previous
  view came back, with the clicked tab still lit by the pointer, while the address showed the new one, until moving
  the pointer over the tabs repainted the page. A test in `test/web/modules.test.ts` fails if a page script writes
  history again. A link to a view (_How heat is scored_) is handled by script for the same reason. The page also sets
  `overscroll-behavior-x: none`, so a sideways scroll does not start a back swipe by accident. No element id equals a
  view name, so a hash never scrolls to an anchor. Every switch
  scrolls to the top of the page. The body
  carries the open view as `data-view` for the styles, so a tab is found by its id, never by that attribute.
- **Text** names what the person can do and what state things are in, not how Stashboard works inside, and says
  a thing once per screen: a reading the scale already shows gets no sentence, an action gets one button. It joins
  clauses with full stops, not semicolons, and lists reasons as separate tags.

- **Forms** are checked by the page, never by the browser: every form has `novalidate`, and no field has
  `required`, `minlength`, `maxlength` or `pattern`. `public/common/checks.js` holds the rules (filled, length,
  names, new passwords, the repeat, authenticator codes). A failed check writes its message in the form's error
  line, marks the field `aria-invalid` with a red border and focuses it, and typing in the field clears the
  mark. The server checks everything again. A test in `test/web/modules.test.ts` fails when a page brings a
  browser check back.
- **Header.** One bar sticks to the top with the logo, the views, the net worth and Settings, plus a sign-out button
  when sign-in is on. Under it, each view starts with its title, the eye that hides amounts, and when balances were
  updated with the Update now button. Adding a wallet or an exchange starts under the account list on the overview,
  and next to the title of the Accounts view.
- **Overview.** The net worth, its changes and its history come first, then notices, then the allocation beside a
  panel with the accounts and Fear & Greed. The other views leave all of that out and start with their own content.
  History opens as one line of the net worth, on an axis fitted to its range so that small moves show. _By category_
  stacks the categories from zero.
- **Adding an account** shows what each choice covers before anything is typed: Wallet carries the ETH, SOL and
  TON logos, Exchange the logos of the exchanges, and the exchange list has a logo on every option. A pasted
  address is recognised by its shape, its network's logo appears inside the field, and the line under it says
  what is read: every EVM chain at once (with the logos of the main ones), Solana tokens and staking, GRAM and
  whitelisted jettons on TON. For Bybit and Gate it shows this server's address to bind the key to.
- **Account list.** `/api/portfolio` lists accounts largest first, so the overview and the Accounts view share one
  order. The overview shows the six largest and folds the rest into an "N more" row that opens the Accounts view, so a
  long list of small wallets does not stretch the panel. An account that is not read yet or out of date keeps its
  row whatever its size, since it needs a look, and a new account, worth nothing until read, would otherwise vanish
  the moment it is added.
- **Settings panel.** The Settings button in the header opens a panel from the right with a tab per category. General has
  who is signed in and the winter theme, Alerts the notifications and Telegram, Sharing the board switch and the
  shared links (copy, open, turn off). Admin is there for the admin only: the people (invite, reset, remove, pending
  links) and Server with the update schedule, the Zerion requests left today and the backup. The panel opens on General.
  It holds nothing the dashboard already shows: hiding amounts is the eye by the net worth, and the last update
  and whether Update now works are on the summary and the button. A section with nothing in it is left out, so
  the board switch shows once someone else is on the server. Shared links stays, and says how to make one, so that
  Sharing is never empty. A new invite or reset link is copied at once, and a pending one can be
  copied again from its row, which for a reset names the person. The lists that grow with use (shared links, people, pending invites) carry their count in
  the heading and show the first few rows, three links, four people, two invites, with _Show all_ for the
  rest. A list one row longer than that shows the row instead of a button that would reveal just one. They
  fold again each time the panel opens. The name to sign in with is shown with a pencil: it turns into a field
  with save and cancel, Enter saves, Escape cancels without closing the panel, and the name must be free.
  While any dialog or the panel is open the page under it does not scroll: wheel and trackpad scrolling over a
  panel whose content fits would otherwise move the dashboard behind it. The page keeps the scrollbar's gutter,
  so the layout does not shift when scrolling stops.
- **Hidden amounts.** One setting per person, stored on the server (`hide_amounts` in `users`), so it holds
  on every device. It turns dollar amounts and quantities into dots: the net worth, the account list,
  allocation legend and tooltips, history axis and tooltip, positions, where-held rows, DeFi and accounts.
  Shares, changes, prices and heat stay. The eye next to the net worth flips the same setting. It is about a
  screen being seen, not a security boundary: the API still returns amounts to the signed-in person. The share
  dialog starts with amounts off while they are hidden.

- **Winter theme.** Snow falls from December to February (`snow.js`) unless the person turned it off (`winter` in
  `users`) or the system asks for less motion. It starts once the portfolio has loaded, so it never flashes for
  someone who has it off. The switch in Settings is there only while snow can fall.

- **Views.** Overview, Positions, Signals, DeFi, Accounts, Board and Projects share one tab bar. The DeFi tab is left
  out while there is no DeFi position worth a dollar, and the overview opens instead when it was the one open. The
  header shows the net worth at its right end whenever the large figure is out of sight, in space kept for it, so no
  tab slides from under the pointer. The header is opaque, so nothing shows through it. Under 1100 pixels the tabs take
  a second row of the header. On a phone they are a glass capsule floating over the bottom, an icon and a label each, sharing the
  width equally, five at most. When more than five views are shown, Overview, Positions, Signals and Accounts stay and
  the rest (DeFi, Board, Projects) move under _More_, which opens a list above the capsule. It lights up when one of its
  views is open and carries the dot of a project in trouble. With five views or fewer there is no _More_. Folded tabs
  are hidden by the phone styles only, so wider screens keep every tab in the header. The capsule is inset because Telegram and the phone round the screen's
  corners, which cut the outer labels of a bar that reached them. The page shows through it blurred, and it turns solid
  for people who ask their system for less transparency. The lens behind the open tab slides by `--at` and `--tabs`,
  its place and the number of slots, _More_ included, which `views.js` sets again when a tab appears or goes. The header must not get a
  `backdrop-filter`: it would become the frame the fixed capsule is placed in. Counts are left out there, except that overheated assets and
  trouble with accounts or projects become a dot on the icon. The bar itself never scrolls: one that could scroll even by a pixel let
  iOS drag the tabs up, down and sideways under a swipe. Arrow keys move between tabs. Tabs get their handlers
  whether hidden or not, since Board starts hidden. Every switch opens the next view at its start. From 1200 pixels the
  column names of Positions and Signals stick under the header. The history chart is resized when the overview is
  shown, because a chart drawn while hidden has no size. A tab's count is what its view lists: DeFi counts its cards,
  one per protocol and chain worth at least a dollar, from the same grouping that draws them.
- **Footer.** It names where the data comes from and links to the guide, the changelog and the source. It sits at the
  bottom of the window when a view is short. The account rows beside the allocation spread to the height of that column,
  so both end level.
- **Progress.** While an update runs, the page asks `/api/progress` every second and shows each account's state in its
  row and the account being read next to the view's title. Until the first of their own accounts is read, the line
  says when it starts ("Update starts in about 40 s"). A row is drawn again only when what it shows changes, so the
  spinning icon of the account being read keeps turning instead of starting over every second. Logos and categories of
  new tokens arrive after an update, so the page reloads its data 20 seconds later.
- **Updates of the server.** `/api/portfolio` carries a stamp of the page's own files. A tab left open across
  a deploy sees the stamp change and reloads, instead of running old code against new answers.
- **Home screen.** Every page but the shared one names `common/manifest.webmanifest` (standalone, starting at `/`), an
  `apple-touch-icon` and a `theme-color` of the page background, so a phone adds Stashboard to its home screen as
  an app with its own icon and no browser bar. The PNGs in `common/icons` are `assets/icon.svg` drawn at 180, 192
  and 512 pixels: the logo's bars on a full square, kept inside the circle Android may cut a maskable icon to, since
  iOS rounds the corners itself and refuses transparency. There is no service worker: nothing is cached or works
  offline. An app on the home screen has no reload, so the page loads its data again when it is shown after more
  than a minute away. That happens when the person opens it, not on a timer.
- **Notices.** Problems are grouped by cause, one notice per cause rather than per account. Only allowance
  notes and failures are shown; routine warnings such as unpriced spam stay in the Accounts view. A row
  gets a clock when some of its balances are older than two scheduled updates. Holdings worth a dollar or more
  that turned overheated and were not dismissed share one notice, largest first, with their share of the
  portfolio. It links to Signals filtered to the overheated zone and can be dismissed. The tab's _N hot_
  count stays either way, since it says what the view lists. Holdings that turned cold get a notice of their
  own after it, with a snowflake in the cold zone's teal, linking to the cold zone. Only assets the person
  holds are scored for it, so it never suggests anything new. The tab counts only overheated assets.
- **Colour.** Eight categorical hues validated for the dark surface are used in a fixed order, and a ninth
  group is "Other". Colour follows the group, not its rank, so a category keeps its hue whatever its size.
  The allocation strip folds groups under 0.5% into "Other". Bands in the history chart get a
  surface-coloured edge, so neighbours stay apart without relying on hue. The heat badge spells out its zone,
  so colour is never the only cue.
- **Figures that can be checked.** Each change at the top is a percentage and the same change in dollars. Both come from
  `periodSince` or `estimateChange`, never from the ends of the chart, which also
  holds accounts added since. Dollars are left out while amounts are hidden. Positions and Accounts end with a total
  that equals the net worth, and positions under a dollar have a line of their own while they are not shown. A price
  of a dollar or more has two decimals, and a smaller one four significant digits.
- **State of the data.** The account panel says whether all accounts are up to date, some have older balances, or some
  need attention. Hovering _Updated_ gives the exact time.
- **Confirmations.** An action that finishes with nothing else to show for it says so in a line at the bottom for four
  seconds: an account added, renamed or removed, a category changed, a link copied or turned off, balances updated. It is
  a manual popover, so it also shows above an open panel. Failures stay on the page until dealt with.
- **Allocation** is net, like the positions and the history chart: a loan is subtracted from every group it
  belongs to (a USDC loan from Stablecoins, from USDC, and from its chain, account and kind), so the groups add
  up to the net worth and each share is of the net worth. A strip can only divide what is held, so it shows the
  groups worth more than zero, in proportion to each other. A group that owes more than it holds, such as a
  borrowed token that was swapped away, is listed after them with a negative amount and share and an outlined
  swatch, and never folds into "Other", so a loan stays visible. When the net worth is not above zero, shares
  are of what is held instead.
- **Chart labels.** The chart measures axis labels on a canvas and draws them in SVG. Both get
  Commissioner, loaded before the first drawing, plus 10 pixels to spare, or the first character of a wide label is cut off.
- **Ordering.** Signals list the largest holdings first: an overheated 10% position matters more than an
  overheated 0.5% one. Positions under a dollar are hidden until asked for; share bars are scaled to the
  largest position. On a phone Positions leaves out quantity, price, share and the 7-day change, so a row fits
  without scrolling sideways. Shares stay in the allocation by asset.
- **QR code.** Dark on light whatever the page theme, because phone cameras read inverted codes poorly.

## Database

One SQLite file, `DATA_DIR/stashboard.db`. Each migration in `src/storage/database.ts` upgrades the schema by one version,
and `PRAGMA user_version` records how many have run.

| Table                | Holds                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`              | People: name, password hash, TOTP secret and last step, admin, hidden amounts, on board, board key and name, short update and its last time |
| `invites`            | Invite and reset tokens, hashed and sealed, who made them, whose sign-in a reset is for, and their expiry                                   |
| `accounts`           | Each person's wallets and exchanges; an exchange is an account like any wallet                                                              |
| `snapshots`          | One row per collection run                                                                                                                  |
| `snapshot_accounts`  | Each account's result in a run: ok with warnings and reported total, or error                                                               |
| `holdings`           | Positions per account and run; `read_at` when it comes from an earlier answer                                                               |
| `signals`            | Market readings and heat score per asset, with the Binance market used or CoinGecko                                                         |
| `price_changes`      | Each asset's latest price change over 24 hours, 7 and 30 days, from the signals run                                                         |
| `price_histories`    | A year of daily closes from CoinGecko per token without a Binance market, and when they were fetched                                        |
| `token_contracts`    | The contract of each token on each chain, as Zerion or the Hedera reader names it                                                           |
| `heat_seen`          | Per person and asset, the start of the overheated episode they dismissed                                                                    |
| `sessions`           | Hashes of session tokens, whose they are, their expiry, and whether Telegram opened them                                                    |
| `telegram_links`     | The Telegram account that opens each person's dashboard                                                                                     |
| `settings`           | Last update and signals run, Zerion's daily allowance, when the chain list was fetched, the sealed VAPID keys                               |
| `logos`              | Where each logo comes from, its stored file, and when it was last tried                                                                     |
| `asset_categories`   | Categories looked up, with the coin's tags                                                                                                  |
| `user_categories`    | Categories each person chose by hand                                                                                                        |
| `exchange_keys`      | Per exchange account: the last four characters of its API key, and the sealed key, secret, passphrase and host                              |
| `shares`             | Shared links: token, whose, when made, when they expire, and the frozen snapshot                                                            |
| `zerion_cache`       | The last Zerion answer per wallet and kind of read                                                                                          |
| `push_subscriptions` | Each device that gets notifications: its push service URL, its keys and whose it is                                                         |
| `notified`           | Per person and topic, the start of the episode they were last notified of                                                                   |
| `projects`           | Projects people added: whose, name, link, share, logo, and the token hashed and sealed                                                      |
| `basis_lots`         | Trade records; a sync rewrites what the source says, never `skipped`, `set_price` or `note`                                                 |
| `basis_sync`         | Per account and source: the cursor, the last good sync, the last error, whether that pass failed, if caught up                              |

A snapshot holds one person's reads in a run, or one account read on its own, and `snapshot_accounts` says
which accounts. Runs before per-person snapshots hold everyone's reads in one. Migration 11 brought people in: the single owner and their hidden-amounts setting became person 1,
the admin, named `admin`, and every account, session, link and hand-chosen category became theirs. An owner
who had already signed up keeps the name `admin` and signs in with it; one who had not picks a name at setup. A migration that rebuilds a table runs with foreign keys off, as SQLite requires, and is
checked with `PRAGMA foreign_key_check` before it commits.

Removing a wallet removes its history with it. Once a day, at start and then checked hourly, the database is
copied with `VACUUM INTO`, which takes a consistent copy while it is in use; the newest 14 copies are kept.

Those copies sit on the same machine, so they do not survive losing the server. The admin can take one away from
Settings: `POST /api/backup` makes a fresh `VACUUM INTO` copy in a temporary folder, answers with it as
`stashboard-<date>.db` and deletes the folder. The page asks for the file as a blob and saves it through a link.
`secret.key` is never part of it (see Security).

## Install, deploy and CI

`install.sh` is the one place that brings a server up, whether it runs there by hand or is called by
`deploy.sh`:

- checks for Docker, Compose, and that the user may use Docker;
- without `config.json`, asks in the terminal for the host name and the keys (validated by pattern, so the
  JSON it writes needs no escaping) and writes it with mode 600; without a terminal it stops and says what to do;
- writes `.env` with the domain for Caddy, and warns when the host name does not resolve to an address of this
  machine (fine behind NAT, a mistake otherwise);
- makes `config.json` readable by the container's `node` user (uid 1000): owned by it when run as root, mode 644
  with a warning otherwise;
- builds the image and runs the key check in a throwaway container. A failing source is reported but does not
  stop the install, since a third-party outage must not block shipping a fix;
- starts the containers, waits up to 90 seconds for the health check, and prints the address and, while no
  account exists, the setup code from the log.

Run again, it updates: nothing is asked because `config.json` exists. `deploy.sh` copies the sources (after
removing the old ones, so deleted files do not linger), `config.json` when the machine running it has one, and
`install.sh`, then runs `install.sh` on the server with `/dev/null` as input, since the SSH session must not
feed it anything. From CI, which has no `config.json`, the server's copy is kept.

CI (`.github/workflows/ci.yml`) checks formatting, types, tests and the shell scripts' syntax on every pull
request and push to `main`. The deploy workflow (`.github/workflows/deploy.yml`) runs on pushes to `main` but
deploys only when the pushed commit belongs to a merged pull request into `main`, which it asks the GitHub API
(`/commits/<sha>/pulls`). That works the same for merge, squash and rebase merges and for pull requests from
forks, whose own events never see the deploy secrets. A commit pushed straight to `main` is checked but not
deployed. It can also be started by hand. It stays off until `DEPLOY_HOST` is set, so forks do not try to
deploy, and it runs the checks again before deploying.

The image runs TypeScript directly on Node 24, so there is no build step; the config is mounted from the
host, and other entry points run the same way (`docker compose run --rm stashboard src/cli/check.ts`). The app
publishes no port: only Caddy reaches it on the compose network. The image is built on the server, so a
Watchtower running there is told to leave it alone. Caddy obtains and renews the HTTPS certificate, which
needs ports 80 and 443 reachable from the internet.

Because Caddy holds ports 80 and 443, other sites on the same server go through it as well. The `Caddyfile`
imports `sites/*.caddy` from a folder mounted next to it, which `deploy.sh` neither copies nor removes and git
ignores. A site added to the `Caddyfile` itself does not last: every deploy copies the file over, and since Caddy
reads it only on start, the site keeps working until the next restart, possibly days later, and then
disappears. An empty folder only makes Caddy log a warning. `install.sh` creates it before starting the
containers.

## Demo

`npm run demo` (`src/cli/demo.ts`) writes a made-up portfolio into `data-demo` and starts the server on it with
`DEMO=1` and the settings of `config.example.json`. The data is deterministic: four accounts (an exchange, an EVM wallet with
an Aave deposit and loan, a Solana wallet with Jito staking, a TON wallet), 90 days of snapshots every six
hours from a seeded random walk ending at fixed prices, a few quantity changes so the history moves, and
signals in all four zones. Two made-up projects report every minute, one of them with a problem; their list is in
a `config.json` the demo writes next to its data. Four made-up people with portfolios of their own, from $4,000 to $144,000, fill the
board, where the admin comes third. The addresses are test vectors or random bytes, not anyone's wallet.

In demo mode the server never collects: no schedule, no collection on start, the update gate is closed with a
reason, and adding or removing accounts, inviting or removing people, and collecting answer 403. Logos are still
fetched, so the demo looks like the real thing when online. The page shows a dismissible notice that the data
is not real. The README screenshots come from the demo.
