# Rental Books

A bookkeeping template for small landlords. You type messages like "Jordan paid 1200 cash" in a Telegram group. The bot turns each message into a proposed entry, and nothing is saved until someone taps ✅. A web dashboard shows profit, occupancy, who owes rent, and investment metrics.

This repo is an empty setup for you to fill in with your own properties. **The sample portfolio in the demo is made up**, and it is used only by the demo page and the tests.

![Dashboard home page with made-up sample data](docs/img/home.png)

**[Try the live demo](https://zmalik-oss.github.io/rental-books/)**. It is a read-only copy of the dashboard with sample data.

## How it works

```mermaid
flowchart LR
  A[Telegram group] -->|message, photo or PDF| B[Cloudflare Worker]
  B -->|message + room list| C[Claude API]
  C -->|tool call| B
  B -->|checked proposal| A
  A -->|tap Save| B
  B --> D[(D1 database)]
  B --> E[(KV file storage)]
  D --> F[Web dashboard]
```

1. The language model only picks a tool and fills in its fields. It never writes to the database and never does the math.
2. `src/actions.js` checks every field against real rooms, tenants, and accounts. If something is missing or unclear, the bot asks.
3. The bot shows the proposed entry. A person confirms it, and only then is it written, with an audit log record.
4. A daily job creates rent bills on the 1st and posts late rent, vacancies, and maintenance reminders.

## Design decisions

| Decision | Why |
|---|---|
| A person approves every entry | A language model can misread a message, and these are financial records |
| Balances are calculated, never stored | Charges and payments are the only source, so totals cannot drift |
| Entries are voided, not deleted | The history stays complete for taxes and lenders |
| Money is stored as whole cents | Avoids rounding errors |
| Questions about money use fixed reports | The model cannot write its own database queries, so the same question gets the same answer |
| Rental-use percentage per property | An owner-occupied house deducts only its rented share |

**Security:** the Telegram webhook needs a secret token. Dashboard sign-in uses a one-time link that expires in 15 minutes, and only hashes of the tokens are stored. Changing property financials needs the admin role. Keys are stored as Cloudflare secrets, never in code.

## Run it

Needs Node 22.5 or later. The tests and demo need no accounts or keys.

```bash
npm test          # runs the real code against an in-memory SQLite database
npm run demo      # rebuilds docs/index.html from the sample data
```

## Set up your own copy

You need a Cloudflare account, a Telegram bot token from @BotFather, and an Anthropic API key.

1. **Install and sign in**
   ```bash
   npm install
   npx wrangler login
   npx wrangler d1 create rental-books
   npx wrangler kv namespace create DOCS
   cp wrangler.example.toml wrangler.toml     # paste in the two IDs
   ```
2. **Fill in your details.** Copy `db/setup.example.sql` to `db/setup.sql` and replace the values in capitals: owners, people, accounts, properties, rooms. Then check `src/config.js` for time zone, late fee, and house rules.
3. **Create the database**
   ```bash
   for f in schema categories setup; do npx wrangler d1 execute rental-books --remote --file db/$f.sql; done
   ```
4. **Add the secrets and deploy.** Make up your own long random values for the last two.
   ```bash
   for s in TELEGRAM_TOKEN ANTHROPIC_API_KEY WEBHOOK_SECRET SETUP_CODE; do npx wrangler secret put $s; done
   npm run deploy
   ```
5. **Connect Telegram.** Open `https://YOUR-WORKER-URL/admin/setup?code=YOUR_SETUP_CODE` once. In @BotFather, turn off the bot's group privacy (`/setprivacy`). Add the bot to your group and send `/bind YOUR_SETUP_CODE`. Each person then sends `/iam` and their name.

Tenants and leases are added by messaging the bot. `wrangler.toml` and `db/setup.sql` are git-ignored, so your details stay out of the repo.

## Layout

```
src/config.js     settings to edit: time zone, late fee, house rules
src/index.js      Worker: Telegram webhook, routes, daily job
src/claude.js     tool definitions and prompt
src/actions.js    checks proposals, writes confirmed entries
src/reports.js    fixed reports the bot can run
src/web/          dashboard page, JSON API, sign-in
db/               tables, expense categories, blank setup file
scripts/          sample data, local database, demo builder
test/             tests
```

## Limits

- The tests cover bookkeeping rules, access control, and dashboard totals. They do not cover how well the model reads messages.
- Expense categories follow US Schedule E. The tax view helps you prepare, and it is not tax advice.
- The default late fee and deposit rules may not match your local law. Check them before using the bot.

Built with Claude as a coding assistant.
