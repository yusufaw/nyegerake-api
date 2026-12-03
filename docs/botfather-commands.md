# BotFather commands

Create one bot through Telegram’s @BotFather and set its token as `MBOT_TOKEN`
in `.env`. This bot supports English → Indonesian, Dutch → English, and
German → English. No separate language bot tokens are needed.

Send `/setcommands` to @BotFather, select the bot, then paste:

```text
start - Choose a language and show available commands
language - Switch your practice language
quiz - Practise translations in both directions
fillblank - Find the missing word in a phrase
add - Add a phrase to your selected language (admin only)
bulk - Add multiple phrases to your selected language (admin only)
```

Each learner chooses a language with `/start` or `/language`. Their choice is
personal, saved across restarts, and used for both quiz modes. The admin's
selected language is also used for `/add` and `/bulk`; set `ADMIN_SENDER_ID` to
your Telegram user ID to enable these commands.

Use a separate development token when testing locally to avoid conflicting
with a deployed bot polling the same token.
