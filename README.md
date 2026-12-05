# signalbotsuper — Telegram VIP stats bot

Parses soft VIP signals, settles them at **22:00 Europe/Podgorica** against free daily OHLC, and DMs the **VIP SIGNALS** day report (Russian labels: day result, signals, account %/$, week bars, streak/WR/RR). Admin `/stats` uses the same layout.

**Never posts stats/alerts to the VIP channel.** Daily report, `/stats` preview, crypto TP/BE alerts, and signal-saved acks go only to `REPORT_CHAT_ID` / `REPORT_USER_ID` (DM `6722858130`). Account «Баланс» = `STARTING_BALANCE_USD` + all-time $ PnL (recomputed from closed pips when needed). Gold/forex keep the daily settle path; crypto can also get live DM alerts. Test period uses **Bitcoin**; from Monday focus **gold** — both mapped (no hard switch).

## Signal format

Requires `#SOFT` plus entry zone and stop (RU or Latin). Example (RU Bitcoin soft):

```
ШОРТ
BITCOIN | BTC | BTCUSD
Зона входа: 43094
Цели: TP1 43943 TP2 44792 TP3 45641
Стоп: 42189
#SOFT
```

Latin / gold-style still works when tagged `#SOFT`:

```
SHORT
GOLD | ZLATO | XAUUSD
Zona ulaza: 3649.85
Ciljevi:
→ TP1: 3646.2
→ TP2: 3642.55
→ TP3: 3638.9
SL: 3655.32
#SOFT
```

- Side **line** (`LONG`/`SHORT`/`ЛОНГ`/`ШОРТ`) is structural only — **side is inferred from levels** (TPs/SL vs entry), not from the label
- Levels are saved **as written** (no mirroring)
- Entry: `Зона входа:` / `Zona ulaza:`
- Stop: `Стоп:` / `SL:`
- Symbols: aliases on one line (`BITCOIN`/`BTC`/`BTCUSD`, `GOLD`/`ZLATO`/`XAUUSD`, …)
- 3 TPs → **33%** each; 4 TPs → **25%** each
- After a hit TP, remaining size → **BE** if the next TP is not hit
- No TP → full **SL**
- Weighted pips on closed legs
- If the channel label disagrees with inferred side, a warning is logged / shown in `/stats`

## Stack

- Node.js 20+ / TypeScript
- [grammY](https://grammy.dev/) Telegram bot (long polling)
- SQLite (`better-sqlite3`) for signals, OHLC cache, settlements
- Free quotes first: **Yahoo Finance** → **Stooq**; optional **Twelve Data** fallback

## Setup

### 1. Create the bot (BotFather)

1. Open Telegram → `@BotFather` → `/newbot`
2. Copy the token somewhere private (password manager). **Never paste tokens into chat.**
3. Optional: `/setprivacy` → Disable, so the bot can read group messages without being @mentioned

### 2. Create / open the VIP group

1. Add the bot to the VIP group as a member (admin not required for reading if privacy is off)
2. Post any message in the group, then get the chat id:
   - Forward a group message to `@userinfobot` / `@getidsbot`, **or**
   - Temporarily run the bot and read `chat.id` from updates, **or**
   - Open `https://api.telegram.org/bot<TOKEN>/getUpdates` after mentioning the bot (keep the token out of shared logs)
3. Group / supergroup ids are negative (e.g. `-1001234567890`)

### 3. Configure env locally

```bash
cp .env.example .env
# edit .env — fill TELEGRAM_BOT_TOKEN and VIP_CHAT_ID only on your machine
```

| Variable | Required | Description |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | yes | From BotFather |
| `VIP_CHAT_ID` | yes | VIP channel/group — **ingest only** (never post stats/alerts here) |
| `REPORT_CHAT_ID` / `REPORT_USER_ID` | yes* | Telegram user id that receives the daily report + alerts (*defaults to `6722858130` when that id is in `ADMIN_USER_ID`) |
| `ADMIN_USER_ID` | no* | Comma-separated Telegram user ids for `/stats`, `/help`, … (e.g. `6722858130,8674834278`). Others ignored silently. |
| `STARTING_BALANCE_USD` | no | Default `1000` — base for day/month/all-time % and $ |
| `RISK_PERCENT_PER_SIGNAL` | no | Default `1` — % of deposit risked per signal full SL (pips→USD) |
| `TWELVEDATA_API_KEY` | no | Used only if Yahoo and Stooq both fail |
| `SQLITE_PATH` | no | Default `./data/vip-stats.db` |
| `REPORT_TZ` | no | Default `Europe/Podgorica` |
| `REPORT_CRON` | no | Default `0 22 * * *` |
| `LIVE_ALERTS_ENABLED` | no | Default `true` — crypto TP/BE DMs to report user |
| `LIVE_ALERT_INTERVAL_MS` | no | Default `180000` (3 min poll) |
| `LIVE_QUOTE_TTL_MS` | no | Default `120000` (reuse last quote) |
| `LIVE_ALERT_LOOKBACK_DAYS` | no | Default `2` unsettled crypto days to watch |

### 4. Install & run

```bash
npm install
npm test
npm run dev          # long polling + 22:00 scheduler
# or
npm run build && npm start
```

Manual settle / repost for today (or a date):

```bash
npm run settle:once
npm run settle:once -- 2026-12-05
DRY_RUN=1 npm run settle:once -- 2026-12-05   # print only, no Telegram post
```

### Admin commands (DM or any chat)

Only the Telegram user id in `ADMIN_USER_ID` can run these; everyone else is ignored silently.

| Command | Effect |
|---|---|
| `/start` | Bot status **plus** the same live day snapshot as `/stats` (open/settled, pips, +/−) |
| `/stats` / `/statistika` | Live day snapshot: open vs settled signals, pips, +/− — **no wait for 22:00**; provisional OHLC preview is **not** written to the DB |
| `/settle_today` | Settle today and DM the report now (never VIP) |
| `/help` | List admin commands |
| `/ping` | Liveness check |

## Live crypto TP / BE alerts

Every few minutes (default **3 min**), the bot:

1. Loads unsettled **crypto** signals (BTC/ETH; gold/forex skipped)
2. Fetches **one last price per unique symbol**, cached for ~2 min
3. DMs the report user when contiguous TPs are tagged, e.g.:
   - `🎯 Первый тейк-профит достигнут!` (then Второй / Третий / Четвёртый)
   - `🛡 Стоп-лосс в безубыток!` once remaining size moves to BE after a TP
4. Records each alert in SQLite so restarts do not double-post

Typical extra quota: ≤ a few Yahoo/Stooq GETs per interval × unique open crypto symbols (usually 0–1).



## Gold (XAUUSD / GOLD / ZLATO) quote path

Aliases `GOLD`, `ZLATO`, `XAU`, `XAUUSD` → canonical **XAUUSD**.

| Provider | Symbol | Notes |
|---|---|---|
| Yahoo (primary) | `GC=F` | COMEX gold futures — free chart v8 OHLC + last |
| Yahoo (alternate) | `XAUUSD=X` | Spot FX gold; tried if `GC=F` fails |
| Stooq | `xauusd` | Free daily CSV / last quote |
| Twelve Data (optional) | `XAU/USD` | Only if Yahoo + Stooq fail |

Live TP/BE alerts stay **crypto-only**; gold settles at 22:00 with the rich DM report. Cache: 1 OHLC bar / symbol / day.

## Settlement schedule

Cron `0 22 * * *` in timezone `Europe/Podgorica` (UTC+1 winter / UTC+2 summer). Each run:

1. Loads today’s stored signals
2. Fetches **one OHLC bar per unique symbol** (cache hit skips network)
3. Settles TP / BE / SL rules
4. DMs the day report to `REPORT_CHAT_ID` (never VIP)

## Price API budget (typical day)

| Provider | Key? | Role | Cost per settle day |
|---|---|---|---|
| Yahoo chart v8 | no | primary | 1 HTTP GET / unique symbol |
| Stooq daily CSV | no | secondary | 1 HTTP GET / unique symbol (only if Yahoo fails) |
| Twelve Data free | optional | last resort | 1 req / unique symbol; free tier ~**800 req/day** |

**Math for a typical VIP day**

- Assume ≤ 20 signals across ≤ **5 unique symbols** (usually just `XAUUSD`)
- Cache key = `(symbol, day)` → at most **5** primary requests per day
- Even in a bad Yahoo outage with Stooq also down: ≤ 5 Twelve Data calls → **&lt; 1%** of the 800/day free quota
- Headroom: 800 ÷ 5 ≈ **160** settle days on Twelve Data alone; with Yahoo/Stooq healthy, Twelve Data usage is **0**

So free quota comfortably covers a typical day with large margin.

## Project layout

```
src/
  index.ts           # bot entry + admin commands
  admin.ts           # ADMIN_USER_ID gating
  alerts/live.ts     # crypto TP/BE DM alerts
  report/format.ts   # VIP SIGNALS Telegram layout
  report/pnl.ts      # pips → USD
  report/stats.ts    # week / streak / WR / equity helpers
  parse/signal.ts    # signal parser + TP weights
  settle/settle.ts   # OHLC settlement + weighted pips
  prices/            # Yahoo / Stooq / Twelve Data + symbol map
  db/store.ts        # SQLite
  report/daily.ts    # settle + format + post
  report/live.ts     # live /stats snapshot (no settle write)
  schedule.ts        # 22:00 cron + live-alert poller
  cli/settle-once.ts # manual settle
tests/               # fixture tests (parse + settle + provider + admin + live + alerts)
```

## Vercel note

The GitHub repo may be linked to Vercel projects. This bot is **not** meant to run on Vercel (long polling + SQLite). `vercel.json` deploys a static stub under `public/` so preview checks can pass; run the bot with `npm run dev` / `npm start` on a normal Node host.

## License

MIT
