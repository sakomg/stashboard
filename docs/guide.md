# Using Stashboard

## The dashboard

The views are in the header, or at the bottom of the screen on a phone. The first, **Overview**, starts with the net
worth, the change over 24 hours, 7 and 30 days, the share held in stablecoins, and the history. Further down are
the allocation, the accounts, largest first, and the crypto Fear & Greed index. The
changes are what the market did: deposits, withdrawals and accounts added in between are left out. Until the history reaches that far back
for at least half of the portfolio, those changes are estimates marked **≈**: today's holdings at the prices
of 24 hours, 7 or 30 days ago. Their help button says how much of the portfolio they cover. Where there is
nothing to estimate yet, a dash stands in, and hovering it says when the change appears. An account's icon
spins while it is being read, and shows a warning when it is out of date. With more than six accounts, the smaller
ones fold into a **more** row that opens the Accounts view, but an account that is not read yet or out of date always
keeps its row. **Add wallet or exchange** is under the list and in the Accounts view.

There are six views, and a seventh when friends share the server:

- **Overview**: the history of the net worth, as one line or split by category, allocation as a strip with a legend,
  grouped by category, asset, chain, account or kind, and the largest positions.
- **Positions**: every asset with its quantity, price, average cost, value, share, changes and heat. RSI and funding are in Signals. Select an
  asset to see every account, chain and protocol it is held in. Click its category to change it. The average
  cost is what you paid on average for the coins you hold now, from your trades and transfers on EVM, Solana, TON
  and Hedera wallets and Bybit. Select it to see every record, leave one out, set a price, add a record by hand,
  or read trades now. Coins the records do not explain are listed as held without a record, and you can set their
  price once every account has been read.
  Until every coin has a priced record, the share covered is shown next to the average. Where there are no
  records, the average entry stands in, marked **≈**: each coin at its price when it arrived, and what an account
  held when you added it at the price of that day. Selling, or moving coins between your accounts, leaves either
  as it is. Stablecoins have none, and selecting theirs only lists the records.
- **Signals**: the heat of the portfolio and of each asset.
- **DeFi**: positions in protocols, net of loans. The tab shows only when there are any.
- **Accounts**: every wallet and exchange, with its status and warnings, to rename or remove. The key button of
  an exchange takes a new API key when the old one expired or was turned off, and keeps the exchange's history.
- **Board**: everyone's portfolio on this server, without names. See [Board](#board).
- **Projects**: your own bots and services. See [Projects](#projects).

On a phone, when there are more than five views, DeFi, Board and Projects are under **More**.

**Settings** (top right) has a tab for each category. **General** has the name you sign in with and, from December to
February, the winter theme. **Alerts** has notifications and Telegram. **Sharing** has the board and your shared links.
The admin also has **Admin**, with the people, the update schedule and a backup. The door next to Settings signs out.

Balances update on their own, as often as Zerion's free allowance lets them (see
[Free-tier limits](#free-tier-limits)). The button next to the update time asks for one now. While it is greyed
out, hovering it says why and when it comes back.

## Heat score

Every asset with a Binance market gets a heat score from 0 (cold) to 100 (overheated), and so does a token in
a wallet that Binance does not list, from CoinGecko's daily prices. It blends five readings, each scored 50 at
its neutral value and 80 at its overheated threshold:

| Reading                                 | Weight | Neutral | Overheated |
| --------------------------------------- | ------ | ------- | ---------- |
| Daily RSI(14)                           | 30%    | 50      | 70         |
| Weekly RSI(14)                          | 25%    | 50      | 75         |
| Funding rate, 3-day average, per 8 h    | 20%    | 0.01%   | 0.03%      |
| Price against its 200-day average       | 15%    | 0%      | +50%       |
| Open interest over 7 days, price rising | 10%    | 0%      | +30%       |

Under 30 is cold, 30 to 60 neutral, 60 to 80 warm, 80 and above overheated. A reading that does not exist for
an asset (no perpetual contract, a short price history) hands its weight to the others; tokenized stocks use
RSI and the average only. Tokens scored from CoinGecko have no futures readings either, and get a score once
there is a weekly RSI, about 15 weeks after they started trading. A new one gets its heat within a day, on the update that fetches its prices. Weights,
thresholds and zones are set under `heat` in `config.json`.

The Signals view says how much of the portfolio sits in each zone, and lists every scored asset with its
readings. A reading that is overheated or cold on its own is coloured. Every reading has a help button with an
explanation and a link to its source.

When something you hold turns overheated, a notice under the accounts says which assets and how much of the
portfolio they are. _Show in Signals_ opens the view with only the overheated assets, and _Dismiss_ hides the
notice on every device you sign in on. An asset that dips into warm and comes back stays dismissed. One that
cools to neutral or cold and then overheats again brings the notice back.

The other end works the same way. When something you hold turns cold, a second notice says which assets and
how much of the portfolio they are, with _Show in Signals_ for the cold ones and _Dismiss_. A rise into
neutral and back keeps it dismissed, and warming up to warm or overheated before turning cold again brings it
back. Only assets already in the portfolio get it. Like the score itself, it describes the market and is not
advice.

This describes market conditions. It is not advice to buy or sell.

## Assets and categories

[`assets.json`](../assets.json) decides how holdings are merged and grouped: which wrappers count as the same
asset (WETH and stETH as ETH), which category an asset belongs to, and which tickers are stocks. Tokenized
stocks are matched by suffix, so `NVDAx`, `NVDAB` and `NVDAon` all count as NVDA. Aave deposit receipts count
as the token that was lent: `aEthWETH` is ETH. TON, the coin's name until its 2026 rename, counts as GRAM.

An asset the file does not mention is looked up on CoinGecko by ticker, and the coin's tags decide its
category. When the lookup is wrong or finds nothing, click the category next to the asset in Positions and
choose one. A category chosen by hand wins over the file and the lookup.

## On a phone

Open the dashboard in Safari or Chrome and choose **Add to Home Screen**. Stashboard opens from its own icon
without the browser bar. On an iPhone it keeps its own sign-in, so it asks you to sign in once more. Each time
you come back to it after a minute or more, it loads the latest balances.

## Notifications

**Notify me on this device** in Settings has the phone or browser tell you when a holding turns overheated or
cold, and when an account stops updating, without opening the dashboard. Each is told once: a holding that
dips and comes back is not news, one that cools down and overheats again is. A notice you dismissed on the page
is not sent. Notifications name assets and accounts, never amounts. On an iPhone, add Stashboard to the Home
Screen first and turn them on there. Turn them on on each device you want them on. Signing out turns them off
for that device.

## Privacy

The eye next to the net worth turns every dollar amount and quantity into dots on every device. Shares, changes and prices stay. It is meant for screens other people can see.

Logos are downloaded by your server and served from it, so your browser never tells a third party which
tokens you hold.

## Sharing

**Share** in Allocation makes a picture of the allocation to copy, download or send, grouped any way the
strip can be. It can also make a link: a snapshot anyone with the link can open without signing in, for 1, 7
or 30 days. Amounts are left out unless you tick **Show amounts**. Sharing in Settings lists the links and turns them
off.

## History

Every update adds a point to the history. An account joins the history when it is first read, so accounts
added one at a time show as steps in the chart.

The badges above the chart mark money that came in (arrow down) or left (arrow up), each with a line to its point on
the chart. Hovering or tapping one gives the amount. Close ones share a badge. Under the chart, the change over the chosen period is split into the market, deposits and withdrawals, and
accounts added. Trades and moves between your own accounts are none of these. Money that comes back within a day has
no mark. **≈** says the amount comes from the change in balances and no transfer record confirms it. Bybit transfers
appear after its history is read, once a day, or when you press **Read trades now** in an asset's records.

## Board

When friends keep their portfolios on the same server, the Board tab lists everyone by net worth, largest
first: the place, a made-up name of a Grand Theft Auto character such as _Tommy Vercetti_, the five largest
holdings with their logos, how many wallets and exchanges, and the amount. The admin sees real names instead. Yours is marked _you_. The name opens that
portfolio in the usual dashboard, to look through Overview, Positions, Signals and DeFi. Accounts are named
after their kind, such as _Binance_ or _Solana wallet 2_, and addresses are never shown. Nothing there can be
changed. _Board_ at the top leads back.

Everyone is on the board until they leave it with **Show me on the board** in Settings. Leaving works both
ways: you no longer see the others either, only your own row, and _Join the board_ brings you back. The board
opens once three people with accounts are on it, so nobody can tell whose the only other portfolio is.

## In Telegram

If the server has a Telegram bot, the overview and Settings link to it until you connect. Press Start in the bot, and
the button next to the message field opens your dashboard there. The first time, sign in as usual. After that your
Telegram account is enough. **Disconnect** under Alerts in Settings, or signing out inside Telegram, ends that.
Notifications and backups need a browser.

Once connected, the bot sends a short update every three days, without a sound: how the portfolio moved, and which
holding rose and fell the most. It has percentages only, never amounts. **Short update every 3 days** in Settings turns
it off.

## Projects

The Projects tab follows your own bots and services: whether each one works, when it last traded, its realized profit
over 24 hours, 30 and 90 days, and its capital. The large figure is your own share, the small one the whole project.
Only you see your projects.

**Add project** takes a name and, if you like, a link that opens from it and your share. With a share of 50%, half of
what the project reports as `own`, or of the total without it, counts as yours. **Copy for an agent** then copies everything a
coding agent needs to connect the project: the address, a secret token, each field and when to send it. The project
sends a small JSON report once a minute, and nothing connects to the project itself. **Connect** under its name shows
the same again, **Edit** changes the name, link and share, and **Remove** stops accepting its reports.

When several people take part in one project, each adds it to their own account with their own name and share, and gets
their own address and token. The project then sends its report to every address. The copied instructions tell the agent
to add yours next to those already there. Nobody sees the others' entries, and changing or removing yours does not affect
them.

With notifications on in Settings, you hear when a project has been silent or has had a problem for five minutes, and
when it works again. The admin hears it in Telegram when that is
[set up](self-hosting.md#projects).

## Free-tier limits

The tightest limit is Zerion's free key: three requests a second, 2,000 a day, and a quarter of the day's
allowance for reads of DeFi positions. Stashboard reads the allowance from Zerion's answers and spaces updates
so a whole day of them fits in it: the more EVM and Solana wallets, the longer the gap, never under 10 minutes. Settings
shows the admin how many requests are left today. Until the gap has passed,
**Update now** is greyed out and says when it comes back. A wallet or exchange you add is read straight away on
its own, without waiting and without reading everyone else's. When Zerion refuses, the last answer is used and
the dashboard says how old it is.

## Signing in

The first account is created on the first visit with the setup code the server prints: a name, a password and
an authenticator app. Its owner is the admin. Anyone can change the name they sign in with: the pencil next to it under
General in Settings. Five wrong attempts from one address lock it out for 15 minutes,
and each authenticator code works once. To reset it, see [troubleshooting](self-hosting.md#troubleshooting).

## Friends

The admin can let friends keep their own portfolio on the same server: _Invite someone_ under Admin in
Settings copies a link that works once, for 7 days. Until it is used, the copy button on its row copies it
again. The friend opens it, picks a name and a password and adds
an authenticator, and from then on signs in like anyone else. Each person sees only their own accounts,
history, categories chosen by hand and shared links, and the others' portfolios on the [board](#board)
without names. Updates read everyone's accounts together, with the one
Zerion key in `config.json`, so more wallets use the daily allowance faster. Whoever runs the server can read
its database, so friends should trust them. Removing a person deletes everything they added.

A friend who forgot their password or lost their authenticator gets a reset link: the key next to their name
under People copies one that works once, for 7 days. Their old sign-in keeps working until the link is used.
There they choose a new password and add the authenticator again, keeping their name, accounts and history,
and every other device they were signed in on is signed out. A new reset link replaces the one before.

Running on your own computer with `npm start`, the dashboard listens on localhost only and stays open until
you create an account at `/setup`. Set `REQUIRE_LOGIN=1` to demand one from the start.
