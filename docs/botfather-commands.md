# BotFather commands

Create separate bots through Telegram’s @BotFather for English → Indonesian,
Dutch → English, and German → English. Configure the resulting tokens in `.env`
using `MBOT_TOKEN`, `DUTCH_BOT_TOKEN`, and `GERMAN_BOT_TOKEN` respectively.

For each bot, send `/setcommands` to @BotFather, select that bot, then paste:

```text
start - Show the language and available commands
quiz - Practise translations in both directions
fillblank - Find the missing word in a phrase
add - Add a phrase (admin only)
bulk - Add multiple phrases (admin only)
```

Each bot uses its configured language pair for quizzes and writes. Set
`ADMIN_SENDER_ID` to your Telegram user ID to enable `/add` and `/bulk`.
Use separate development bot tokens when testing locally.
