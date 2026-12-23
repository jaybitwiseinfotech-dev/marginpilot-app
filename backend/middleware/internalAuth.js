const crypto = require("crypto");
const AppError = require("../utils/AppError");

let warnedMissingSecret = false;

/**
 * Verifies the shared internal secret header (`x-internal-secret`) sent by the
 * React Router server (`app/env.server.js`).
 *
 * - In production (`NODE_ENV === "production"`), `INTERNAL_API_SECRET` is required.
 * - In development, if `INTERNAL_API_SECRET` is set, it is strictly enforced;
 *   if unset, requests are allowed with a single startup warning so local dev continues working.
 */
function internalAuth(req, _res, next) {
  const configuredSecret = process.env.INTERNAL_API_SECRET;
  const isProd = process.env.NODE_ENV === "production";

  if (!configuredSecret) {
    if (isProd) {
      return next(new AppError("Backend internal authentication is not configured", 503));
    }
    if (!warnedMissingSecret) {
      warnedMissingSecret = true;
      console.warn(
        "[Security] INTERNAL_API_SECRET is not set. Set it in both .env and backend/.env for production."
      );
    }
    return next();
  }

  const providedSecret = String(req.headers["x-internal-secret"] || "");
  const expectedBuf = Buffer.from(configuredSecret, "utf8");
  const providedBuf = Buffer.from(providedSecret, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return next(new AppError("Unauthorized internal API request", 401));
  }

  return next();
}

module.exports = internalAuth;
