// All circulation rules live here so they can be tuned without touching logic.
const path = require('path');

const HOUR = 60 * 60 * 1000;

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  DB_PATH: process.env.DB_PATH || path.join(__dirname, '..', 'library.db'),
  // How long a checkout lasts before access expires automatically.
  LOAN_MS: (Number(process.env.LOAN_HOURS) || 48) * HOUR,
  // When a held set becomes free, how long the next person has to collect it.
  HOLD_PICKUP_MS: (Number(process.env.HOLD_PICKUP_HOURS) || 24) * HOUR,
  // Renewals are only allowed when nobody is waiting.
  MAX_RENEWALS: Number(process.env.MAX_RENEWALS) || 1,
  SESSION_MS: 30 * 24 * HOUR,
  SWEEP_INTERVAL_MS: 60 * 1000,
};
