/**
 * Standardized JSON response helpers for backend controllers.
 */
function sendSuccess(res, data, { statusCode = 200, message, count, ...extra } = {}) {
  const payload = { success: true };
  if (message !== undefined) payload.message = message;
  if (count !== undefined) payload.count = count;
  if (data !== undefined) payload.data = data;
  Object.assign(payload, extra);
  return res.status(statusCode).json(payload);
}

function sendError(res, message = "Internal server error", statusCode = 500) {
  return res.status(statusCode).json({
    success: false,
    error: message,
  });
}

module.exports = {
  sendSuccess,
  sendError,
};
