const AppError = require("../utils/AppError");

/**
 * Extracts the shop domain from query, body, or x-shop-domain header.
 */
function resolveShop(req) {
  const raw =
    (req.query && req.query.shop) ||
    (req.body && req.body.shop) ||
    req.headers["x-shop-domain"];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/**
 * Requires a valid shop identifier on the request and sets req.shop.
 */
function requireShop(req, _res, next) {
  const shop = resolveShop(req);
  if (!shop) {
    return next(new AppError("Shop query parameter is required", 400));
  }
  req.shop = shop;
  return next();
}

/**
 * Attaches req.shop with a fallback default for demo-capable endpoints.
 */
function attachShop(defaultShop = "demo.myshopify.com") {
  return function shopMiddleware(req, _res, next) {
    req.shop = resolveShop(req) || defaultShop;
    return next();
  };
}

module.exports = {
  resolveShop,
  requireShop,
  attachShop,
};
