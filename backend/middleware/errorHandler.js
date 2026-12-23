const AppError = require("../utils/AppError");
const { sendError } = require("../utils/apiResponse");

/**
 * Handles requests to undefined routes.
 */
function notFoundHandler(req, res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
}

/**
 * Centralized Express error-handling middleware.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || (err.name === "ValidationError" ? 400 : 500);
  const isProd = process.env.NODE_ENV === "production";
  const clientMessage =
    isProd && statusCode >= 500
      ? "Internal server error"
      : err.message || "Internal server error";

  if (statusCode >= 500) {
    const safePath = String(req.originalUrl || "").split("?")[0];
    console.error(`[Error] ${req.method} ${safePath}:`, {
      name: err?.name || "Error",
      message: err?.message || "Unknown error",
      statusCode,
    });
  }

  return sendError(res, clientMessage, statusCode);
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
