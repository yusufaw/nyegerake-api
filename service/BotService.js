'use strict';
const { Telegraf } = require('telegraf');
const crypto = require('node:crypto');
const defaultService = require('./SentencesService');
const defaultPreferences = require('./BotPreferenceService');
const { PAIRS, getPair } = require('../lib/phrases');
const { FLAGS, HTML, escapeHtml, languageRoute, formatPhrase } = require('../lib/botFormatting');
const { shuffle } = require('../utils/ArrayUtils');
const compliments = require('../compliments.json');
const STOPWORDS = {
  en: new Set('a an the is am are was were be been being to of in on at for and or but with as by from it this that your you my i me'.split(' ')),
  nl: new Set('de het een en of in op aan van voor met is zijn ik je jij u we wij ze zij dit dat'.split(' ')),
  de: new Set('der die das ein eine und oder in an auf von für mit ist sind ich du wir sie es zu'.split(' '))
};
const normalize = text => text.normalize('NFKC').trim().toLowerCase().replace(/[.,!?;:]+$/u, '');
function buildBlankedPhrase(phrase, language = 'en') {
  const words = phrase.trim().split(/\s+/u);
  const eligible = words.map((word, index) => index).filter(index => /\p{L}|\p{N}/u.test(words[index]) && !STOPWORDS[language]?.has(normalize(words[index])));
  const pool = eligible.length ? eligible : words.map((word, index) => index);
  const index = pool[Math.floor(Math.random() * pool.length)];
  return { blanked: words.map((word, i) => i === index ? '_'.repeat(Array.from(word).length) : word).join(' '), answer: words[index] };
}
function createBot(config, { service = defaultService, preferences = defaultPreferences, bot = new Telegraf(config.token) } = {}) {
  const quizzes = new Map();
  const blanks = new Map();
  const latestBlank = new Map();
  const ownerKey = ctx => `${ctx.chat.id}:${ctx.from.id}`;
  const compliment = () => Array.isArray(compliments) && compliments.length ? compliments[Math.floor(Math.random() * compliments.length)] : 'Great job!';
  function remember(map, value) {
    const now = Date.now();
    for (const [key, row] of map) if (row.expires <= now) map.delete(key);
    if (map.size >= 1000) map.delete(map.keys().next().value);
    const token = crypto.randomBytes(8).toString('hex');
    map.set(token, { ...value, expires: now + 24 * 60 * 60 * 1000 });
    return token;
  }
  function find(map, token) {
    const row = map.get(token);
    if (!row || row.expires <= Date.now()) { map.delete(token); return null; }
    return row;
  }
  const revealOptions = token => ({ ...HTML, reply_markup: { inline_keyboard: [[{ text: 'Reveal answer', callback_data: `blank:${token}` }]] } });
  async function sendQuiz(chatId, { userId } = {}) {
    // Private scheduled messages follow the recipient's selection. Shared
    // scheduled group quizzes use the configured pair, never another user's.
    const ownerId = userId ?? (Number(chatId) > 0 ? chatId : null);
    const pair = ownerId !== null
      ? await preferences.getLanguage(ownerId)
      : getPair(config.scheduledPair || 'en-id');
    const [row] = await service.getOneSentence(pair.id);
    if (!row) return bot.telegram.sendMessage(chatId, 'This language library is empty. Phrases can be added through the web admin.');
    const reverse = Math.random() < 0.5;
    const field = reverse ? 'phrase' : 'meaning';
    const alternatives = await service.getSentencesExcept(row, pair.id, field);
    if (!alternatives.length) return bot.telegram.sendMessage(chatId, 'This library needs at least two phrases with different meanings for a multiple-choice quiz. You can try /fillblank now.');
    const choices = shuffle([row, ...alternatives]);
    const labels = ['A', 'B', 'C', 'D'];
    const optionsText = choices.map((choice, index) => `<b>${labels[index]}.</b> ${escapeHtml(choice[field])}`).join('\n\n');
    const token = remember(quizzes, { row, pair: pair.id, userId: ownerId === null ? null : String(ownerId), correct: choices.findIndex(choice => String(choice._id) === String(row._id)), chatId });
    try {
      const message = await bot.telegram.sendMessage(chatId,
        `🧠 <b>${reverse ? `What's the ${pair.source} translation?` : `What's the ${pair.target} meaning?`}</b>\n${languageRoute(pair, reverse)}\n\n<b>${escapeHtml(reverse ? row.meaning : row.phrase)}</b>\n\n${optionsText}\n\n<i>Tap a letter below to answer.</i>`,
        { ...HTML, reply_markup: { inline_keyboard: [choices.map((choice, index) => ({ text: labels[index], callback_data: `quiz:${token}:${index}` }))] } });
      quizzes.get(token).messageId = message.message_id;
      return message;
    } catch (error) { quizzes.delete(token); throw error; }
  }
  async function showLanguages(ctx) {
    const current = await preferences.getLanguage(ctx.from.id);
    return ctx.reply(`🌍 <b>Choose your language</b>\n\n<b>Current:</b> ${languageRoute(current)}\n<i>Your choice applies to your quizzes in every chat.</i>\n\n<b>Ready to practise?</b>\n/quiz — Multiple choice\n/fillblank — Find the missing word\n/language — Switch languages`, {
      ...HTML,
      reply_markup: { inline_keyboard: PAIRS.map(pair => [{
        text: `${pair.id === current.id ? '✓ ' : ''}${languageRoute(pair)}`,
        callback_data: `language:${ctx.from.id}:${pair.id}`
      }]) }
    });
  }
  bot.command('start', showLanguages);
  bot.command('language', showLanguages);
  bot.command('quiz', ctx => sendQuiz(ctx.chat.id, { userId: ctx.from.id }));
  bot.command('fillblank', async ctx => {
    const pair = await preferences.getLanguage(ctx.from.id);
    const [row] = await service.getOneSentence(pair.id);
    if (!row) return ctx.reply('This language library is empty. Phrases can be added through the web admin.');
    const key = ownerKey(ctx);
    const previous = latestBlank.get(key);
    if (previous) blanks.delete(previous);
    const blank = buildBlankedPhrase(row.phrase, pair.phraseLanguage);
    const token = remember(blanks, { ...blank, row, key, pair: pair.id, userId: String(ctx.from.id) });
    // Bound per-user pointers along with the expiring question cache.
    for (const [owner, value] of latestBlank) if (!blanks.has(value)) latestBlank.delete(owner);
    latestBlank.set(key, token);
    return ctx.reply(`✏️ <b>Fill in the missing ${pair.source} word!</b>\n${languageRoute(pair)}\n\n${FLAGS[pair.phraseLanguage]} <b>${escapeHtml(blank.blanked)}</b>\n\n${FLAGS[pair.meaningLanguage]} <i>${escapeHtml(row.meaning)}</i>\n\n<i>Type the missing word, or tap Reveal answer.</i>`, revealOptions(token));
  });
  bot.on('text', async ctx => {
    if (ctx.message.text.startsWith('/')) return;
    const key = ownerKey(ctx);
    const token = latestBlank.get(key);
    const pending = find(blanks, token);
    if (!pending) return;
    if ((await preferences.getLanguage(ctx.from.id)).id !== pending.pair) {
      blanks.delete(token); latestBlank.delete(key);
      return ctx.reply('Your language has changed. Start a new question with /fillblank.');
    }
    if (normalize(ctx.message.text) !== normalize(pending.answer)) return ctx.reply('💭 <b>Not quite. Try again!</b>\n<i>You can also reveal the answer below.</i>', revealOptions(token));
    blanks.delete(token); latestBlank.delete(key);
    return ctx.reply(`✅ <b>${escapeHtml(compliment())}</b>\n\n${formatPhrase(pending.row)}`, HTML);
  });
  bot.on('callback_query', async ctx => {
    const data = ctx.callbackQuery.data || '';
    const [type, token, index] = data.split(':');
    if (type === 'language') {
      if (token !== String(ctx.from.id)) return ctx.answerCbQuery('Use /language to choose your own language.');
      if (!PAIRS.some(pair => pair.id === index)) return ctx.answerCbQuery('This language is unavailable. Use /language to choose again.');
      const current = await preferences.getLanguage(ctx.from.id);
      const pair = await preferences.setLanguage(ctx.from.id, index);
      if (current.id !== pair.id) {
        for (const [id, quiz] of quizzes) if (quiz.userId === String(ctx.from.id)) quizzes.delete(id);
        for (const [id, blank] of blanks) if (blank.userId === String(ctx.from.id)) {
          blanks.delete(id); latestBlank.delete(blank.key);
        }
      }
      await ctx.answerCbQuery(`Selected: ${pair.source}`);
      return ctx.editMessageText(`✅ <b>Language selected</b>\n${languageRoute(pair)}\n\n/quiz — Start a quiz\n/fillblank — Find the missing word\n/language — Switch languages`, HTML);
    }
    if (type === 'blank') {
      const pending = find(blanks, token);
      if (!pending || pending.key !== ownerKey(ctx)) return ctx.answerCbQuery('This question has expired or belongs to another learner.');
      if ((await preferences.getLanguage(ctx.from.id)).id !== pending.pair) {
        blanks.delete(token); latestBlank.delete(pending.key);
        return ctx.answerCbQuery('Your language changed. Start a new question with /fillblank.');
      }
      blanks.delete(token); latestBlank.delete(pending.key);
      await ctx.answerCbQuery();
      return ctx.editMessageText(`💡 <b>The missing word was:</b> ${escapeHtml(pending.answer)}\n\n${formatPhrase(pending.row)}`, HTML);
    }
    if (type === 'quiz') {
      const pending = find(quizzes, token);
      if (!pending || String(pending.chatId) !== String(ctx.chat.id) || pending.messageId !== ctx.callbackQuery.message.message_id || !/^[0-3]$/.test(index || '')) {
        return ctx.answerCbQuery('This quiz has expired. Start another with /quiz.');
      }
      if (pending.userId !== null && pending.userId !== String(ctx.from.id)) return ctx.answerCbQuery('This quiz belongs to another learner. Start your own with /quiz.');
      if (pending.userId !== null && (await preferences.getLanguage(ctx.from.id)).id !== pending.pair) {
        quizzes.delete(token);
        return ctx.answerCbQuery('Your language changed. Start a new quiz with /quiz.');
      }
      quizzes.delete(token);
      await ctx.answerCbQuery();
      const feedback = Number(index) === pending.correct
        ? `✅ <b>${escapeHtml(compliment())}</b>`
        : '💡 <b>Not quite. Here is the correct phrase:</b>';
      return ctx.editMessageText(`${feedback}\n\n${formatPhrase(pending.row)}`, HTML);
    }
    return ctx.answerCbQuery('Start a fresh quiz with /quiz.');
  });
  bot.catch(async (error, ctx) => {
    console.error('Bot failed:', error.name);
    try { await ctx.reply('Something went wrong. Please try again.'); } catch { /* Telegram may be unavailable. */ }
  });
  return { bot, sendQuiz };
}
module.exports = { createBot, buildBlankedPhrase, normalize };
