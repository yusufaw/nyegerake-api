'use strict';
const { getPair } = require('./phrases');

const FLAGS = { en: '🇬🇧', id: '🇮🇩', nl: '🇳🇱', de: '🇩🇪' };
const HTML = { parse_mode: 'HTML' };

// Phrase text is authored in the admin, so it must stay literal in Telegram HTML.
function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function languageRoute(pair, reverse = false) {
  const source = `${FLAGS[pair.phraseLanguage]} ${pair.source}`;
  const target = `${FLAGS[pair.meaningLanguage]} ${pair.target}`;
  return reverse ? `${target} → ${source}` : `${source} → ${target}`;
}

function formatPhrase(row) {
  const pair = getPair(`${row.phraseLanguage}-${row.meaningLanguage}`);
  return `${FLAGS[pair.phraseLanguage]} <b>${escapeHtml(row.phrase)}</b>\n\n${FLAGS[pair.meaningLanguage]} <i>${escapeHtml(row.meaning)}</i>`;
}

module.exports = { FLAGS, HTML, escapeHtml, languageRoute, formatPhrase };
