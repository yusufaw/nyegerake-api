'use strict';
require('dotenv').config();
const { connectDatabase, mongoose } = require('../lib/db');
const Model = require('../model/SentencesModel');
const { validatePhrase, getPair } = require('../lib/phrases');
async function migrate({ apply = false } = {}) {
  const rows = await Model.collection.find({}).toArray();
  const seen = new Map();
  const operations = [];
  const errors = [];
  for (const row of rows) {
    try {
      const isLegacy = !row.phraseLanguage && !row.meaningLanguage;
      const pair = getPair(isLegacy ? 'en-id' : `${row.phraseLanguage}-${row.meaningLanguage}`);
      const entry = validatePhrase({ phrase: row.phrase, meaning: row.meaning ?? row.indonesian }, pair.id);
      const key = `${pair.id}:${entry.phraseKey}`;
      if (seen.has(key)) { errors.push(`Duplicate records: ${seen.get(key)} and ${row._id}`); continue; }
      seen.set(key, row._id);
      const needsUpdate = Object.entries(entry).some(([field, value]) => row[field] !== value);
      if (needsUpdate) operations.push({ updateOne: { filter: { _id: row._id }, update: { $set: entry } } });
    } catch (error) { errors.push(`Invalid record ${row._id}: ${error.message}`); }
  }
  if (errors.length) throw new Error(`Migration stopped before making changes. Resolve these records first:\n${errors.join('\n')}`);
  if (apply) {
    if (operations.length) await Model.collection.bulkWrite(operations, { ordered: true });
    await Model.createIndexes();
  }
  return { scanned: rows.length, updated: operations.length, applied: apply };
}
if (require.main === module) {
  (async () => {
    await connectDatabase();
    const result = await migrate({ apply: process.argv.includes('--apply') });
    console.log(`${result.applied ? 'Applied' : 'Dry run'}: ${result.scanned} records checked, ${result.updated} ${result.applied ? 'updated' : 'would change'}.`);
    if (!result.applied) console.log('Back up the collection and stop writers before running again with --apply.');
  })().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
}
module.exports = { migrate };
