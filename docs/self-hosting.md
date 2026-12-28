# Self-hosting Stashboard

This guide takes you from an empty server to a running dashboard with HTTPS, and covers updating, backups,
moving to another server and the problems people usually hit.

## What you need

- **A Linux server** that is always on: 1 vCPU, 1 GB of memory and 2 GB of disk are plenty. Any VPS works;
  the guide assumes Ubuntu or Debian.
- **Docker** with the Compose plugin.
- **A host name** pointing at the server. A free [DuckDNS](https://www.duckdns.org) subdomain works.
- **Ports 80 and 443** reachable from the internet, for the HTTPS certificate and the dashboard.
- **Free API keys** for the data sources you use (see [API keys](#api-keys)).

## 1. Point a host name at the server

With DuckDNS: sign in, create a subdomain (for example `mystash`), and set its IPv4 address to your server's
public address. If the server has an IPv6 address, set that too, or leave it empty; a wrong IPv6 record breaks
the certificate. The host name is then `mystash.duckdns.org`.

With your own domain, create an `A` record (and an `AAAA` record for IPv6) for a name such as
`stash.example.com`.

Check it from the server: `getent hosts mystash.duckdns.org` should print the server's address.

## 2. Install Docker

Follow the official guide for your system: https://docs.docker.com/engine/install/. On Ubuntu and Debian the
convenience script works:

```sh
curl -fsSL https://get.docker.com | sh
```

If a firewall is on, open the web ports. With `ufw`:

```sh
ufw allow 80/tcp
ufw allow 443/tcp
```

## 3. Install Stashboard

```sh
git clone https://github.com/sakomg/stashboard.git /opt/stashboard
cd /opt/stashboard
./install.sh
```

The installer:

1. asks for the host name and the API keys (press Enter to skip an optional one) and writes `config.json`;
2. checks that the host name points at this machine;
3. builds the image, checks every key against its service, and starts two containers: the app and
   [Caddy](https://caddyserver.com), which obtains and renews the HTTPS certificate;
4. waits until the app is healthy and prints the address and a **setup code**.

## 4. Create your account

Open `https://your-host/setup` and:

1. enter the setup code. It proves the server is yours, so whoever finds the address first cannot claim it.
   The server prints it in its log on every start until the account exists:
   `docker compose logs stashboard | grep setup-code`;
2. choose the name you will sign in with and a password of at least 12 characters;
3. scan the QR code with an authenticator app (any TOTP app works) and enter one code.

From then on every page needs a sign-in. Sessions last 30 days. You are the admin: under People in Settings you
can invite friends, each with their own accounts, reset their sign-in and remove them.

A server set up before people came in keeps its account as the admin's, with the name `admin`: sign in with
that name, the same password and the same authenticator, then change the name at the top of Settings.

## 5. Add your accounts

Use **Add wallet or exchange** on the dashboard.

- **Wallets**: paste a public address, or a Hedera account ID such as `0.0.10985916`. The network (EVM, Solana,
  TON or Hedera) is recognised from it. One EVM address covers every EVM chain and DeFi protocol Zerion knows, and
  the Lighter and Aster exchanges.
- **Exchanges**: Binance, Bybit, OKX, Gate or BingX, with an API key that can only read. See
  [Exchange keys](#exchange-keys).

The first update starts as soon as an account is added and usually takes under a minute.

## API keys

All of them are free.

| Service   | Needed for                                    | Where                                                                |
| --------- | --------------------------------------------- | -------------------------------------------------------------------- |
| Zerion    | EVM and Solana wallets                        | [developers.zerion.io](https://developers.zerion.io)                 |
| TonAPI    | TON wallets. Works without a key, much slower | [tonconsole.com](https://tonconsole.com)                             |
| CoinGecko | Heat off Binance, logos, categories. Optional | Demo key at [coingecko.com/en/api](https://www.coingecko.com/en/api) |

The keys live in `config.json` on the server, which git ignores. To change one, edit the file and run
`./install.sh` again.

### Exchange keys

Every exchange is added on the dashboard under **Add wallet or exchange**, **Exchange**. Stashboard reads the
key's permissions before saving it and refuses a key that can trade, transfer or withdraw, naming the
permissions to turn off. The secret, and the OKX passphrase, are encrypted before they are stored, and the page
only ever shows the last four characters of the key.

A key need not be bound to an IP address. Bybit and Gate turn off a key without one after a while, so for them
the dialog shows your server's address with a copy button to bind the key to.

When a key expires or you make a new one, give it to the exchange in the Accounts view with its key button. The
exchange keeps its history, which removing it and adding it again would delete.

**Binance.** Open **API Management**, create a **System generated** key, tick **Enable Reading** only, and
leave IP access unrestricted.

**Bybit.** Open **API**, create a **System-generated** key with **Read-Only** permissions, tick every box it offers
(they only allow reading, and Funding and Earn are read only with them), and bind it to your server's public address,
which the dialog shows. A key without an IP address expires after three months. A key from Bybit's regional sites
(Turkey, Kazakhstan, Georgia, UAE, Indonesia) works too: the site that issued it is found when it is added. Bybit EU
keys are not supported, since its API is open only to brokers.

**OKX.** Open **API**, create a key with only the **Read** permission, leave its IP address empty,
and keep the passphrase you set: the dashboard asks for it. Keys from my.okx.com (EEA) and app.okx.com (US) work
too, and are recognised by themselves.

**Gate.** Open **API Management** and create an **APIv4** key on the main account. Turn on **Spot Trading**,
**Perpetual Futures**, **Margin Trading (Unified Account)**, **Earn**, **Wallets** and **Account**, each
**Read Only**, and leave **Withdraw** off. Account is where Gate tells whether the key can trade, so a key
without it is refused. Margin Trading is what reads a unified account: without it only Spot is read. Bind the
key to your server's public address, which the dialog shows, since Gate turns off a key without one after 90
days. A key of a
sub-account cannot be checked and is refused.

**BingX.** Open **API Management**, create a key with only **Read** ticked, and leave the IP address empty: BingX
keeps a read-only key working without one. Spot, Funding and perpetual and standard futures are read. Earn, copy
trading and grid bots have no API, so a warning on the account names them with their value.

## Configuration

`config.json`:

| Key                        | Meaning                                                                                    | Default                              |
| -------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------ |
| `zerion.apiKey`            | Zerion key                                                                                 |                                      |
| `tonapi.apiKey`            | TonAPI key                                                                                 |                                      |
| `coingecko.apiKey`         | CoinGecko demo key                                                                         |                                      |
| `domain`                   | The host name the dashboard is served on                                                   |                                      |
| `schedule.balancesMinutes` | How often balances are read, at least 5, never more often than the Zerion allowance allows | 60                                   |
| `schedule.signalsMinutes`  | How often heat signals are recomputed                                                      | 240                                  |
| `heat`                     | Weights, thresholds and zones of the heat score                                            | see [the guide](guide.md#heat-score) |

`projects` and `telegram` are optional, see [Projects](#projects).

[`assets.json`](../assets.json) decides how holdings are merged and grouped; see
[the guide](guide.md#assets-and-categories).

## Projects

Everyone can add their own bots and services in the Projects tab, see [the guide](guide.md#projects). Each one reports
to Stashboard, so Stashboard holds no key that reaches them. The admin's can also be kept in `config.json`, which adds a
logo by address, a share, and an id of your choice. Add them there, with a token of your own for each
(`openssl rand -hex 32`), and run `./install.sh`:

```json
"projects": [
  { "id": "my-bot", "name": "My bot", "url": "https://bot.example.com", "token": "…" }
],
"telegram": { "botToken": "…", "chatId": "…" }
```

The tab shows the image named as `"logo": "https://…"` here, or else the `logo` the project sends in its report, or
else the icon of the site at `url`. Without any, the first letters of the name stand in. A site behind a password has
no icon Stashboard can read, so such a project sends its own.

If you run a project with partners, add your part of it as `"share": 0.5`: the tab then counts that part of the
project's `own` figures as yours.

The project then sends a report once a minute. Everything in it is optional, and amounts are in dollars. `day`,
`month` and `quarter` are realized profit over 24 hours, 30 and 90 days. `logo` is a small image as a data URI, such as
`data:image/svg+xml;base64,…`, and the whole report is at most 16 KB:

```sh
curl https://your-host/api/projects/my-bot/report \
  -H 'Authorization: Bearer THE_TOKEN' -H 'Content-Type: application/json' \
  -d '{ "problem": null, "lastTradeAt": "2026-12-27T11:32:00Z",
        "day": { "total": 12.5, "own": 8 }, "month": { "total": 310, "own": 190 },
        "quarter": { "total": 870, "own": 540 }, "capital": { "total": 5000, "own": 3000 } }'
```

With `telegram` set, a message about the admin's projects comes when one has not reported for five minutes, when a `problem` lasts five
minutes, and when it works again. Make the bot with [@BotFather](https://t.me/BotFather) and press Start in it first.

The same bot opens the dashboard inside Telegram, on a phone or in the desktop app. When `chatId` is your private chat
and `domain` is set, a **Stashboard** button appears next to the message field after a restart. Sign in once with your
password and code, and that Telegram account opens the dashboard without them from then on. Anyone who can use your
Telegram can then see your portfolio, so give Telegram a passcode. **Disconnect** in Settings takes it back.

Stashboard cannot tell you that its own server is down. [`watchdog.sh`](../watchdog.sh) does that from another
server: run it every minute with `STASHBOARD_URL`, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in the environment. It
writes after five failed checks in a row, and once more when Stashboard answers again.

## Updating

```sh
cd /opt/stashboard
git pull
./install.sh
```

The database is migrated on start. The page reloads itself when it notices the new version.

## Other sites on the same server

Caddy holds ports 80 and 443, so another site on this server goes through it too. Put the site's block in a file
ending in `.caddy` in `sites/`, next to the `Caddyfile`, for example `/opt/stashboard/sites/blog.caddy`:

```caddyfile
blog.example.com {
	reverse_proxy blog:8080
}
```

Then reload Caddy:

```sh
cd /opt/stashboard
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

Caddy reaches the site's container by name when that container is on the `stashboard_default` network. Updates
leave `sites/` alone. Do not add the site to the `Caddyfile` itself: every update replaces that file, and the
site disappears the next time Caddy restarts.

## Backups

Once a day the app copies the database to `backups/` inside its data volume and keeps the last 14. That covers
a bad update or a damaged file, not a lost server, so take a copy off the machine now and then. The admin can
download a fresh one from the dashboard: **Download backup** under Server in Settings, with your password and an
authenticator code. Exchange keys in it are encrypted with `secret.key`, which never changes, so copy it off the
server once. From the server itself, the backups and the key are:

```sh
docker compose cp stashboard:/data/backups ./backups
docker compose cp stashboard:/data/secret.key ./secret.key
```

Keep `secret.key` somewhere safe: with a backup it unlocks the stored exchange keys. A backup restored without
it keeps everything except the exchange keys, which you then add again.

### Restoring or moving to another server

1. Install Stashboard on the new server as above, then stop the app: `docker compose stop stashboard`.
2. Put the backup and the key in the Stashboard folder as `restore/stashboard.db` and `restore/secret.key`, and
   copy them into the data volume with the right owner:

   ```sh
   docker compose run --rm --no-deps -u root --entrypoint sh -v "$PWD/restore:/restore:ro" stashboard -c \
     'cp /restore/stashboard.db /data/stashboard.db && cp /restore/secret.key /data/secret.key &&
      rm -f /data/stashboard.db-wal /data/stashboard.db-shm &&
      chown node:node /data/stashboard.db /data/secret.key && chmod 600 /data/secret.key'
   docker compose start stashboard
   ```

3. Point the host name at the new server. If an exchange key is restricted to the old address, add the new
   one on the exchange.

## Deploying from your own computer

Instead of cloning on the server, you can keep the repository on your computer and push it:

```sh
./deploy.sh root@your-server            # SSH_PORT=2222 ./deploy.sh root@your-server for another port
```

It copies the project and your `config.json` to `/opt/stashboard` and runs `install.sh` there.

### Continuous deployment from a fork

The workflow in [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) deploys every pull request
merged into `main`, and can be started by hand. A commit pushed straight to `main` is not deployed. It stays
off until the repository has these settings under _Settings → Secrets and variables → Actions_:

| Kind     | Name                 | Value                                                                |
| -------- | -------------------- | -------------------------------------------------------------------- |
| Variable | `DEPLOY_HOST`        | Server address. Deploys stay off until this is set                   |
| Variable | `DEPLOY_USER`        | SSH user, default `root`                                             |
| Variable | `DEPLOY_PORT`        | SSH port, default `22`                                               |
| Variable | `DEPLOY_DIR`         | Remote directory, default `/opt/stashboard`                          |
| Secret   | `DEPLOY_SSH_KEY`     | Private key of a deploy-only SSH key pair                            |
| Secret   | `DEPLOY_KNOWN_HOSTS` | Optional: output of `ssh-keyscan <host>`, pins the server's host key |

The pipeline never sees `config.json`. Install once with `./install.sh` on the server or `./deploy.sh` from
your computer; later deploys keep the server's copy.

## Command line

On the server, prefix the commands with `docker compose run --rm stashboard`, for example
`docker compose run --rm stashboard src/cli/check.ts`. Locally, use npm:

| Command                        | What it does                                                     |
| ------------------------------ | ---------------------------------------------------------------- |
| `npm run check`                | Calls every source once and reports which keys and accounts work |
| `npm run collect`              | Reads every account, stores a snapshot and prints the portfolio  |
| `npm run collect -- --show`    | Prints the stored portfolio without calling any API              |
| `npm run collect -- --signals` | Recomputes and prints the heat signals                           |
| `npm run auth:reset`           | Removes the admin's sign-in so it can be set up again            |

## Troubleshooting

**The browser says the connection is not private, or the site does not load.** Caddy could not get a
certificate yet. Check that the host name points at the server (and that there is no wrong `AAAA` record), that
ports 80 and 443 are open, and read `docker compose logs caddy`.

**I lost the setup code.** Restart the app and read it again:
`docker compose restart stashboard && docker compose logs stashboard | grep setup-code`.

**I forgot the password or lost the authenticator.** Remove the admin's sign-in and set it up again. History
and accounts are kept. Until then friends cannot sign in either:

```sh
docker compose run --rm stashboard src/cli/auth-reset.ts && docker compose restart stashboard
```

**A friend forgot their password or lost their authenticator.** Press the key next to their name under People
in Settings. It copies a reset link that works once, for 7 days. On it they choose a new password and add the
authenticator again, under the same name. Their accounts and history stay, and every device they were signed
in on is signed out.

**The exchange refused the key.** The key, the secret or, for OKX, the passphrase is wrong, or the key does not
allow the server's IP address. When the exchange says which, the message says so. Bybit also refuses servers in
the US.

**An account says it is out of date.** Its source failed on the last update; the notice says why, and the last
good balances are shown meanwhile. Zerion's free allowance is the usual cause. The settings panel shows how
much of it is left today.

**The update button is greyed out.** Updates are spaced so a whole day of them fits in Zerion's daily
allowance, and none run while that allowance is used up. Hovering the button says which, and when it comes back.
Settings shows the admin how many Zerion requests are left today.

## Uninstalling

```sh
cd /opt/stashboard
docker compose down          # stops the containers, keeps the data
docker compose down -v       # also deletes the database, the keys and the certificates
```
