# MarginPilot AI — Shopify App Store Submission & Scope Justification

## 1. API Scopes Justification (For Shopify App Review & Listing)

MarginPilot AI requests only the minimum scopes required for its profit intelligence, pricing, inventory, and promotional features:

| Scope | Why It Is Required | Where It Is Used |
| :--- | :--- | :--- |
| `read_products` | Syncs the merchant's product catalog, variants, prices, and images into the profit calculator, analytics, and leakage tools. | `app/utils/shopifyCatalog.server.js` |
| `write_products` | Updates product variant prices and `compareAtPrice` when a merchant explicitly applies a recommended price or schedules a sale campaign. | `app/utils/shopifySalePriceSync.server.js`, `app/routes/app.smart-pricing-advisor.jsx` |
| `read_orders` | Syncs store orders, line items, discounts, shipping, and refunds to calculate real-time net profit (no customer PII is stored). | `app/utils/orderSync.server.js`, `app/routes/webhooks.orders.*.jsx` |
| `read_inventory` | Reads variant `inventoryQuantity` and `inventoryItem.unitCost` to compute GMROI, trapped working capital, and default COGS. | `app/utils/shopifyCatalog.server.js` |
| `write_discounts` | Creates Shopify Automatic Basic Discounts when a merchant launches a scheduled sale campaign from AI Sales Forecasting. | `app/utils/shopifyDiscount.server.js` |

## 2. Pre-Submission Partners Dashboard Checklist

Before running `shopify app deploy` and submitting for Shopify App Store review:

1. **Production URLs (`shopify.app.toml` & Partners Dashboard)**
   - Replace `https://example.com` in `shopify.app.toml` (`application_url` and `redirect_urls`) with your live production HTTPS domain (e.g., `https://app.yourdomain.com` and `https://app.yourdomain.com/auth/callback`).
   - Confirm the same URLs are saved in the Shopify Partners Dashboard under **App setup → URLs**.
2. **Environment Variables (Production)**
   - Set `NODE_ENV=production`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES`, `BACKEND_URL`, and a shared `INTERNAL_API_SECRET` in both frontend and backend environments.
3. **App Listing & Compliance**
   - Add a live **Privacy Policy URL**, **Terms of Service URL**, and **Support Email / URL** in the Shopify Partners Dashboard.
   - Ensure screenshots and feature descriptions match the active embedded Polaris UI.
