'use strict';
const Model = require('../model/SentencesModel');
const { InputError, validatePhrase, phraseKey, pairFilter, presentPhrase } = require('../lib/phrases');
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const validId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
async function getById(id, pair) {
  if (!validId(id)) return null;
  const row = await Model.findOne({ $and: [{ _id: id }, pairFilter(pair)] }).lean();
  return row ? presentPhrase(row) : null;
}
async function assertNoDuplicates(entries, pair, exceptId) {
  // Include unmigrated rows, whose normalized keys do not exist yet.
  const rows = await Model.find(pairFilter(pair)).select('phrase').lean();
  const existing = new Set(rows.filter(row => String(row._id) !== exceptId).map(row => phraseKey(row.phrase)));
  const seen = new Set();
  for (const entry of entries) {
    if (existing.has(entry.phraseKey) || seen.has(entry.phraseKey)) throw new InputError(`“${entry.phrase}” already exists in this language pair.`);
    seen.add(entry.phraseKey);
  }
}
async function addBulkSentences(data, pair = 'en-id') {
  const entries = data.map(row => validatePhrase({ ...row, meaning: row.meaning ?? row.indonesian }, pair));
  await assertNoDuplicates(entries, pair);
  return Model.insertMany(entries.map(entry => ({ ...entry, ...(pair === 'en-id' ? { indonesian: entry.meaning } : {}) })));
}
async function addNewSentence(data, pair = 'en-id') {
  const [row] = await addBulkSentences([data], pair);
  return presentPhrase(row);
}
async function updateSentence(id, data, pair) {
  if (!validId(id)) return null;
  const entry = validatePhrase(data, pair);
  await assertNoDuplicates([entry], pair, id);
  const update = { ...entry, updated_at: new Date(), ...(pair === 'en-id' ? { indonesian: entry.meaning } : {}) };
  const row = await Model.findOneAndUpdate({ $and: [{ _id: id }, pairFilter(pair)] }, { $set: update }, { new: true, runValidators: true }).lean();
  return row ? presentPhrase(row) : null;
}
async function removeSentence(id, pair) {
  if (!validId(id)) return null;
  return Model.findOneAndDelete({ $and: [{ _id: id }, pairFilter(pair)] });
}
async function listSentences(pair, search = '', page = 1) {
  const filter = pairFilter(pair);
  const query = search ? { $and: [filter, { $or: ['phrase', 'meaning', 'indonesian'].map(field => ({ [field]: { $regex: escapeRegex(search), $options: 'i' } })) }] } : filter;
  const total = await Model.countDocuments(query);
  const pages = Math.max(1, Math.ceil(total / 20));
  page = Math.min(page, pages);
  const rows = await Model.find(query).sort({ created_at: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean();
  return { entries: rows.map(presentPhrase), total, page, pages };
}
async function getOneSentence(pair = 'en-id') {
  return (await Model.aggregate([{ $match: pairFilter(pair) }, { $sample: { size: 1 } }])).map(presentPhrase);
}
async function getSentencesExcept(sentence, pair = 'en-id', answerField = 'meaning') {
  const normalized = answerField === 'meaning' ? { $ifNull: ['$meaning', '$indonesian'] } : '$phrase';
  return (await Model.aggregate([
    { $match: { $and: [pairFilter(pair), { _id: { $ne: sentence._id } }] } },
    { $addFields: { quizAnswer: normalized } },
    { $match: { quizAnswer: { $ne: sentence[answerField], $type: 'string' } } },
    { $group: { _id: '$quizAnswer', row: { $first: '$$ROOT' } } },
    { $sample: { size: 3 } }, { $replaceRoot: { newRoot: '$row' } }
  ])).map(presentPhrase);
}
module.exports = { getById, addNewSentence, addBulkSentences, updateSentence, removeSentence, listSentences, getOneSentence, getSentencesExcept, assertNoDuplicates };
