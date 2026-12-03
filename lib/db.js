'use strict';
const mongoose = require('mongoose');
const { mongoSettings } = require('./config');
mongoose.set('strictQuery', true);
async function connectDatabase(env = process.env) {
  const { url, dbName } = mongoSettings(env);
  await mongoose.connect(url, { dbName, serverSelectionTimeoutMS: 10000 });
  return mongoose;
}
module.exports = { mongoose, connectDatabase };
