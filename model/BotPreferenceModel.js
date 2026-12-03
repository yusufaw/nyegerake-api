const mongoose = require('mongoose');
const { PAIRS } = require('../lib/phrases');

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  pair: { type: String, required: true, enum: PAIRS.map(pair => pair.id) }
}, { timestamps: true });

module.exports = mongoose.model('bot_preference', schema);
