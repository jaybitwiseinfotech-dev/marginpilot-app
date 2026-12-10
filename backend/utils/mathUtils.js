/**
 * Shared numeric and financial rounding helpers.
 */
function safeNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundTo(value, decimals = 2) {
  const num = safeNumber(value, 0);
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
}

function roundCurrency(value) {
  return roundTo(value, 2);
}

function roundPercent(value) {
  return roundTo(value, 1);
}

function clamp(value, min, max) {
  return Math.min(Math.max(safeNumber(value, min), min), max);
}

module.exports = {
  safeNumber,
  roundTo,
  roundCurrency,
  roundPercent,
  clamp,
};
