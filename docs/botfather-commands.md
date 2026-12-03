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
```

Each learner chooses a language with `/start` or `/language`. Their choice is
personal, saved across restarts, and used for both quiz modes. Add and manage
phrases through the web admin at `/admin`. Updating the command list above
removes the previous phrase-entry commands from Telegram’s command menu.

Use a separate development token when testing locally to avoid conflicting
with a deployed bot polling the same token.

## Profile setup

### About

Send `/setabouttext` to BotFather, select the bot, then paste:

```text
Practise English, Dutch and German with quick quizzes. Choose your language and learn one phrase at a time.
```

### Description

Send `/setdescription` to BotFather, select the bot, then paste:

```text
A little practice. A world of words. 🌍

Build your vocabulary with phrase quizzes:
🇬🇧 English ↔ 🇮🇩 Indonesian
🇳🇱 Dutch ↔ 🇬🇧 English
🇩🇪 German ↔ 🇬🇧 English

🧠 /quiz — Choose the correct translation
✏️ /fillblank — Find the missing word
🌍 /language — Switch languages anytime

Your language choice is remembered.
Tap Start to begin!
```

### Description picture

Upload
[description-picture.png](botfather/description-picture.png) under Edit Description
Picture; the image is 640 × 360 pixels.

### Bot profile picture

Send `/setuserpic` to BotFather, select the bot, then upload
[profile-picture.png](botfather/profile-picture.png). This square cat mascot is designed
for the circular avatar shown in Telegram chats.

### Privacy policy

The service provides a public `/privacy` page with `@ucup_aw` as the contact.
After deployment, set BotFather's Privacy Policy URL to your service's public
HTTPS address followed by `/privacy`. The page does not require an admin login.
