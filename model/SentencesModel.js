const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  phrase: { type: String, required: true, maxlength: 500 },
  meaning: { type: String, maxlength: 500 },
  phraseLanguage: { type: String, enum: ['en', 'nl', 'de'] },
  meaningLanguage: { type: String, enum: ['en', 'id', 'de'] },
  phraseKey: String,
  indonesian: String,
  created_at: { type: Date, default: Date.now },
  updated_at: Date
}, { autoIndex: false });
schema.index({ phraseLanguage: 1, meaningLanguage: 1, phraseKey: 1 }, {
  name: 'unique_phrase_per_pair', unique: true, partialFilterExpression: { phraseKey: { $type: 'string' } }
});
module.exports = mongoose.model('sentence', schema);
