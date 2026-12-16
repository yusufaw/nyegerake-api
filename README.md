# nyegerake-api

A multilingual Telegram quiz service with a mobile-first private admin website.
One Express application and MongoDB database support four phrase libraries
and one Telegram bot with a personal language picker:

| Library | Phrase language | Meaning language |
| --- | --- | --- |
| English → Indonesian | English | Indonesian |
| Dutch → English | Dutch | English |
| German → English | German | English |
| Dutch → German | Dutch | German |

## Local setup

Requires Node.js 20+ and a running MongoDB instance (local or Atlas).

```sh
npm ci
```

If `.env` does not exist, copy `example.env` to `.env`. Set `MONGO_URL` and
`MONGO_DB_NAME`. The database name is passed separately to MongoDB, so an Atlas
URI with query parameters works without rearranging the URL.

Create the single website admin interactively:

```sh
npm run admin:setup
```

This asks for a username and password, stores a salted scrypt hash and a random
session secret in `.env`, and preserves your other settings. Password input is
hidden. Use at least 12 characters. There is no registration or password recovery
page. Run the same command to replace credentials; replacing them signs out
existing sessions after restart. `.env` is ignored by Git and Docker.

Start the service:

```sh
npm start
```

Open <http://localhost:3000/admin>. `/` continues to display the service status.
Use `npm run dev` for automatic server restarts when source files change.
Startup waits for MongoDB and the phrase index before accepting requests.

Set `BOTS_ENABLED=false` in `.env` when developing only the website. Otherwise,
the configured `MBOT_TOKEN` starts Telegram polling immediately. Use separate
development tokens to avoid conflicting with a deployed bot using the same token.

To open the admin on your phone, connect the phone to the same Wi-Fi network and
visit `http://YOUR_COMPUTER_LAN_IP:3000/admin`. `localhost` on the phone refers to
the phone itself. Development mode allows HTTP cookies; production requires HTTPS.

## Admin website

- `/admin/login`: single username/password login.
- `/admin`: separate language libraries, counts, search and 20-entry pagination.
- `/admin/new?pair=nl-en`: add a phrase, with **Save and add another** keeping the
  selected language and clearing the form after a successful save.
- `/admin/bulk?pair=de-en`: paste up to 100 entries, preview, then confirm saving.
- Edit forms and a dedicated confirmation page for deletion.

Forms retain submitted text on validation errors. Mobile uses phrase cards,
large controls, and single-column forms; wider screens use a table layout.
The admin works without JavaScript, with JavaScript adding automatic language
switching and a warning before discarding entered text.

Bulk format, one phrase and meaning per line:

```text
Goedemorgen - Good morning
Dank je wel - Thank you
Tot ziens - Goodbye
```

All entries are validated and checked for duplicates before an import starts.
A concurrent writer or interrupted database operation can still cause a partial
bulk import; inspect the library before retrying. A unique index protects
normalized phrases within each language pair. The same phrase can exist in
different language pairs. Phrase keys normalize Unicode, case and whitespace.

## Login and production setup

Login uses a server-verified password hash, session-ID rotation, MongoDB-backed
sessions with a 12-hour expiration, HttpOnly/SameSite cookies, CSRF tokens, and
rate limiting of failed login attempts (10 per IP per 15 minutes). Admin HTML is
not cached. All management routes require an authenticated session. No default
admin password is shipped; an unconfigured admin returns 503, while the bot and the
public API remain available. Partial/invalid credential settings fail startup.

For production:

- Set `NODE_ENV=production` and expose the site through HTTPS.
- Set `TRUST_PROXY=1` only if there is exactly one trusted reverse proxy that
  overwrites forwarded headers and prevents direct public access to Node.
  Otherwise leave it `0`; cookie security and login rate limiting depend on this.
- Keep `SESSION_SECRET` private and at least 32 characters. Changing it revokes
  existing signed session cookies after restart.
- Use one application process: Telegram polling, active quiz state and the login
  limiter are process-local. Do not use PM2 cluster mode for this service.

`npm run admin:password` is also available if you want to generate a password hash
without modifying `.env`. Changing `.env` requires restarting the application.

## Telegram bot

Use one Telegram bot for every language library. Set `MBOT_TOKEN` to that bot's
BotFather token and `BOTS_ENABLED=true`, then restart the service. Additional
`DUTCH_BOT_TOKEN` / `GERMAN_BOT_TOKEN` and their chat/schedule settings are no longer
used; existing phrase records do not need any changes for this switch.

In Telegram, send `/start` or `/language` and tap a language pair:

- English → Indonesian
- Dutch → English
- German → English
- Dutch → German

Each learner's selection is stored in MongoDB by Telegram user ID, persists across
service restarts, and applies in every chat. New users default to English →
Indonesian. A learner's choice does not change anyone else's, including in group
chats. Picker buttons can only be used by the person who requested the picker.
Switching languages clears that learner's unfinished questions; another learner's
questions are preserved. The website continues to manage the four libraries
separately.

Commands:

- `/start`: show the current language and language picker.
- `/language`: switch the language used for new questions.
- `/quiz`: random multiple-choice quiz in either translation direction using the
  learner's selected library. Distractors use the same pair and distinct answer
  text. Full answers appear in the message with A/B/C/D buttons below, so long
  answers can wrap on phones. Bold prompts and option letters, italic hints,
  and language flags help distinguish questions from answers. Four choices are
  shown when available, fewer for small libraries; at least two distinct answers
  are needed. A quiz requested by a learner can only be answered by that learner,
  including in groups.
- `/fillblank`: find the missing word, with meaning as a hint. Incorrect attempts
  can be retried; the learner can reveal the answer. Pending answers are scoped
  to the learner and chat. Word selection supports all three source languages.

Phrase entry and bulk imports are available in the web admin at `/admin`.
Individual entries can also be added through the optional authenticated MCP
endpoint described below. The bot provides language selection and quizzes. `ADMIN_SENDER_ID` is
no longer used. If the bot's Telegram command menu still lists the old entry
commands, replace it with the list in [BotFather setup](docs/botfather-commands.md).

Scheduled sends use `SCHEDULED_CHAT_ID`, `QUIZ_SCHEDULE` (default `0 21 * * *`),
and `QUIZ_TIMEZONE` (default `Asia/Jakarta`). A missing chat ID disables scheduled
sends. For a private chat, the scheduled quiz follows the recipient's saved
language (default English → Indonesian). For a group, set `SCHEDULED_LANGUAGE` to
`en-id`, `nl-en`, `de-en`, or `nl-de`; the default is `en-id`. This shared group quiz can be
answered by any member and does not change personal preferences. The service
still sends to only the configured destination; choosing a language does not
subscribe users to daily messages. Schedules are configured in `.env`, not the
admin website. Set an explicit timezone when moving an installation that
previously relied on the server timezone.

Quiz callbacks use short random IDs rather than answer text, so long phrases and
Telegram callback limits do not conflict. Active quiz state is bounded, expires
in 24 hours and resets on restart. Older buttons then ask the user to start a new
quiz; saved language preferences remain available. See
[BotFather setup](docs/botfather-commands.md).

## Existing data and migration

Old `{ phrase, indonesian, created_at }` documents remain readable as English →
Indonesian without migration. New records use:

```json
{
  "phrase": "Goedemorgen",
  "phraseLanguage": "nl",
  "meaning": "Good morning",
  "meaningLanguage": "en",
  "phraseKey": "goedemorgen",
  "created_at": "..."
}
```

English → Indonesian writes also maintain `indonesian` for compatibility.
IDs and existing timestamps are preserved by migration. Nothing migrates
production data automatically.

First inspect the proposed migration:

```sh
npm run migrate:phrases
```

The dry run detects invalid or duplicate records before changing anything. Resolve
reported records, back up the collection using your MongoDB backup tooling, and
stop the app and other database writers. Then apply and restart:

```sh
npm run migrate:phrases -- --apply
npm start
```

The migration is repeatable and preserves the legacy `indonesian` field. No legacy
fields or records are deleted. The partial unique index is installed on startup
for new records and during migration for migrated records.

## Public API

- `GET /`: plain-text service status.
- `GET /today`: random English → Indonesian phrase, preserving
  `{ "phrase": "...", "indonesian": "..." }`. Returns 404 for an empty library
  and a generic 500 response for database errors.

## MCP for ChatGPT and Claude

Enable an OAuth-protected remote MCP endpoint at `/mcp` to search and add phrases
from an LLM conversation. It exposes `list_language_pairs`, `search_entries`, and
`add_entry`, using the same validation, duplicate protection and language libraries
as the admin website. Editing, deletion and bulk imports remain in the admin.

MCP is disabled by default. Configure a public HTTPS URL, an OAuth identity
provider and the owner's provider subject before enabling it. The app verifies
short-lived signed API access tokens and enforces `phrases:read` / `phrases:write`;
admin session cookies do not authorize MCP. No LLM API key is needed.

See [MCP setup and connection guide](docs/mcp-setup.md) for provider requirements,
environment settings, ChatGPT/Claude setup, smoke tests and revocation behavior.

## Verification

```sh
npm test
npm run test:ui
```

Integration tests start an isolated temporary `mongod` on a random local port;
set `MONGOD_BIN` if it is not on your PATH. They never connect to your `.env`
database or launch a Telegram bot. Browser checks additionally require Google
Chrome (or a Playwright-installed browser selected with `PLAYWRIGHT_CHANNEL`).
They cover login, adding/editing, bulk preview/save, delete confirmation, logout,
and layouts from 320px to 1440px. Screenshots are saved to your system temp folder.
Telegram handlers are exercised with a fake transport; live delivery still needs
valid development bot tokens and a manual check in Telegram.

## Docker and deployment

```sh
docker build -t nyegerake-api .
docker run --env-file .env -p 3000:3000 nyegerake-api
```

The Docker image uses Node.js 22 and installs production dependencies only.
`deploy.sh` retains the existing SSH/PM2 deployment; it does not configure new
credentials, tokens, HTTPS, or run migrations. See `example.env` for all settings.

## Structure

```text
app.js                     Express app and admin wiring
index.js                   Database startup, HTTP server, bots and schedules
routes/admin.js            Login and protected phrase management
views/admin/               EJS pages and shared partials
public/admin/              Responsive CSS, JavaScript and brand mark
lib/                       Configuration, database, auth and phrase validation
model/                     Phrase schema and persisted bot language preferences
service/                   Phrase operations, language preferences and bot factory
scripts/                   Admin setup, migration and browser checks
test/                      Integration coverage
support/                   Isolated test database helper
```
