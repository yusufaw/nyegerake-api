'use strict';
const Model = require('../model/BotPreferenceModel');
const { getPair } = require('../lib/phrases');

async function getLanguage(userId, fallback = 'en-id') {
  const preference = await Model.findById(String(userId)).lean();
  return getPair(preference?.pair || fallback);
}

async function setLanguage(userId, pairId) {
  const pair = getPair(pairId);
  await Model.updateOne({ _id: String(userId) }, { $set: { pair: pair.id } }, { upsert: true, runValidators: true });
  return pair;
}

module.exports = { getLanguage, setLanguage };
