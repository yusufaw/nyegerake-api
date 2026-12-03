'use strict';
const FLAGS = { en: '🇬🇧', id: '🇮🇩', nl: '🇳🇱', de: '🇩🇪' };
const PAIRS = [
  { id: 'en-id', phraseLanguage: 'en', meaningLanguage: 'id', label: 'English → Indonesian', source: 'English', target: 'Indonesian' },
  { id: 'nl-en', phraseLanguage: 'nl', meaningLanguage: 'en', label: 'Dutch → English', source: 'Dutch', target: 'English' },
  { id: 'de-en', phraseLanguage: 'de', meaningLanguage: 'en', label: 'German → English', source: 'German', target: 'English' },
  { id: 'nl-de', phraseLanguage: 'nl', meaningLanguage: 'de', label: 'Dutch → German', source: 'Dutch', target: 'German' }
];
class InputError extends Error {}
function getPair(id = 'en-id') {
  const pair = PAIRS.find(item => item.id === id);
  if (!pair) throw new InputError('Choose a supported language pair.');
  return pair;
}
function phraseKey(phrase) { return phrase.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase(); }
function validatePhrase(data, pairId) {
  const pair = getPair(pairId);
  const phrase = typeof data.phrase === 'string' ? data.phrase.trim() : '';
  const meaning = typeof data.meaning === 'string' ? data.meaning.trim() : '';
  if (!phrase || !meaning) throw new InputError('Enter both a phrase and its meaning.');
  if (phrase.length > 500 || meaning.length > 500) throw new InputError('Keep the phrase and meaning to 500 characters each.');
  return { phrase, meaning, phraseKey: phraseKey(phrase), phraseLanguage: pair.phraseLanguage, meaningLanguage: pair.meaningLanguage };
}
function parseBulk(text, pairId) {
  if (typeof text !== 'string' || !text.trim()) throw new InputError('Paste at least one phrase and meaning.');
  const lines = text.split(/\r?\n/u).map((line, index) => ({ line: line.trim(), number: index + 1 })).filter(item => item.line);
  if (lines.length > 100) throw new InputError('Import up to 100 phrases at a time.');
  const seen = new Set();
  return lines.map(({ line, number }) => {
    const separator = line.indexOf(' - ');
    if (separator < 0) throw new InputError(`Line ${number}: use Phrase - Meaning.`);
    let entry;
    try { entry = validatePhrase({ phrase: line.slice(0, separator), meaning: line.slice(separator + 3) }, pairId); }
    catch (error) { throw new InputError(`Line ${number}: ${error.message}`); }
    if (seen.has(entry.phraseKey)) throw new InputError(`Line ${number}: this phrase appears more than once.`);
    seen.add(entry.phraseKey);
    return entry;
  });
}
function pairFilter(pairId) {
  const pair = getPair(pairId);
  const exact = { phraseLanguage: pair.phraseLanguage, meaningLanguage: pair.meaningLanguage };
  if (pair.id !== 'en-id') return exact;
  return { $or: [exact, { phraseLanguage: { $exists: false }, meaningLanguage: { $exists: false }, indonesian: { $type: 'string' } }] };
}
function presentPhrase(row) {
  const value = row.toObject ? row.toObject() : row;
  return { ...value, meaning: value.meaning ?? value.indonesian, phraseLanguage: value.phraseLanguage || 'en', meaningLanguage: value.meaningLanguage || 'id' };
}
module.exports = { FLAGS, PAIRS, InputError, getPair, phraseKey, validatePhrase, parseBulk, pairFilter, presentPhrase };
