# signalbotsuper — Telegram VIP stats bot

Parses LONG/SHORT signals from a VIP Telegram group, settles them at **22:00 Europe/Podgorica** against free daily OHLC, and posts a pip report (+/− per signal and day total).

## Signal format

```
SHORT
GOLD | ZLATO | XAUUSD
Zona ulaza: 3649.85
Ciljevi:
→ TP1: 3646.2
→ TP2: 3642.55
→ TP3: 3638.9
SL: 3655.32
```

- Side: `LONG` or `SHORT`
- Symbols: aliases on one line (`GOLD` / `ZLATO` / `XAUUSD` → one quote ticker)
- 3 TPs → **33%** each; 4 TPs → **25%** each
- After a hit TP, remaining size → **BE** if the next TP is not hit
- No TP → full **SL**
- Weighted pips on closed legs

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
| `VIP_CHAT_ID` | yes | VIP group chat id |
| `TWELVEDATA_API_KEY` | no | Used only if Yahoo and Stooq both fail |
| `SQLITE_PATH` | no | Default `./data/vip-stats.db` |
| `REPORT_TZ` | no | Default `Europe/Podgorica` |
| `REPORT_CRON` | no | Default `0 22 * * *` |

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

Commands in the VIP chat: `/ping`, `/settle_today`.

## Settlement schedule

Cron `0 22 * * *` in timezone `Europe/Podgorica` (UTC+1 winter / UTC+2 summer). Each run:

1. Loads today’s stored signals
2. Fetches **one OHLC bar per unique symbol** (cache hit skips network)
3. Settles TP / BE / SL rules
4. Posts the day report to `VIP_CHAT_ID`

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
  index.ts           # bot entry
  parse/signal.ts    # signal parser + TP weights
  settle/settle.ts   # OHLC settlement + weighted pips
  prices/            # Yahoo / Stooq / Twelve Data + symbol map
  db/store.ts        # SQLite
  report/daily.ts    # settle + format + post
  schedule.ts        # 22:00 cron
  cli/settle-once.ts # manual settle
tests/               # fixture tests (parse + settle + provider fallback)
```

## Vercel note

The GitHub repo may be linked to Vercel projects. This bot is **not** meant to run on Vercel (long polling + SQLite). `vercel.json` deploys a static stub under `public/` so preview checks can pass; run the bot with `npm run dev` / `npm start` on a normal Node host.

## License

MIT
