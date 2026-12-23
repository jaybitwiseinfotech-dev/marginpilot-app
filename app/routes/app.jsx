import { Link, Outlet, useLoaderData, useRouteError, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider as ShopifyAppProvider } from "@shopify/shopify-app-react-router/react";
import { AppProvider as PolarisAppProvider, Page, Box } from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import { authenticate } from "../shopify.server";
import PageLoadingState from "../components/PageLoadingState";
import TopRightToastManager from "../components/TopRightToastManager";

const PAGE_META = {
  "/app/dashboard": {
    title: "MarginPilot AI Dashboard",
    subtitle: "Store profit overview, setup readiness, priority alerts, and live app activity.",
    loadingTitle: "Loading MarginPilot Dashboard...",
    loadingDesc: "Syncing store catalog, margin health, and recent app activity.",
  },
  "/app/analytics": {
    title: "MarginPilot AI — Store Profit Analytics",
    subtitle: "Executive profit, 6-item cost waterfall, and margin health intelligence across your Shopify catalog.",
    loadingTitle: "Loading Store Profit Analytics...",
    loadingDesc: "Aggregating Shopify catalog, cost waterfalls, and margin health metrics.",
  },
  "/app": {
    title: "MarginPilot AI Dashboard",
    subtitle: "Store profit overview, setup readiness, priority alerts, and live app activity.",
    loadingTitle: "Loading MarginPilot Dashboard...",
    loadingDesc: "Syncing store catalog, margin health, and recent app activity.",
  },
  "/app/profit-calculator": {
    title: "MarginPilot AI — Profit Calculator",
    subtitle: "Select any Shopify store product to calculate real, fully-loaded profit.",
    loadingTitle: "Loading AI Profit Calculator...",
    loadingDesc: "Fetching store catalog, pricing matrix, and inventory data.",
  },
  "/app/hidden-cost-detector": {
    title: "MarginPilot AI — Hidden Cost Detector",
    subtitle: "Audits invisible shipping deficits, packaging, processor take-rates, ad CAC, and return losses.",
    loadingTitle: "Loading Hidden Cost Detector...",
    loadingDesc: "Auditing invisible shipping deficits, processor take-rates, ad CAC, and return losses.",
  },
  "/app/smart-pricing-advisor": {
    title: "MarginPilot AI — Smart Pricing Advisor",
    subtitle: "Recommends the best selling price based on fully loaded costs and target margins.",
    loadingTitle: "Loading Smart Pricing Advisor...",
    loadingDesc: "Computing target margin recommendations, loaded costs, and competitor intelligence.",
  },
  "/app/pricing-advisor": {
    title: "MarginPilot AI — Smart Pricing Advisor",
    subtitle: "Recommends the best selling price based on fully loaded costs and target margins.",
    loadingTitle: "Loading Smart Pricing Advisor...",
    loadingDesc: "Computing target margin recommendations, loaded costs, and competitor intelligence.",
  },
  "/app/competitor-price-intelligence": {
    title: "Competitor Price Intelligence",
    subtitle: "Tracks competitor product prices and price changes — so pricing decisions account for the market.",
    loadingTitle: "Loading Competitor Price Intelligence...",
    loadingDesc: "Fetching competitor product prices, margin advantages, and market positioning.",
  },
  "/app/competitor-pricing": {
    title: "Competitor Price Intelligence",
    subtitle: "Tracks competitor product prices and price changes — so pricing decisions account for the market.",
    loadingTitle: "Loading Competitor Price Intelligence...",
    loadingDesc: "Fetching competitor product prices, margin advantages, and market positioning.",
  },
  "/app/product-profitability-ranking": {
    title: "Product Profitability Ranking",
    subtitle: "Rank products from most profitable to least profitable. Spot margin draggers and scale marketing on real profit drivers.",
    loadingTitle: "Loading Product Profitability Ranking...",
    loadingDesc: "Ranking catalog net margins, revenue tiers, and profit champions.",
  },
  "/app/profitability-ranking": {
    title: "Product Profitability Ranking",
    subtitle: "Rank products from most profitable to least profitable. Spot margin draggers and scale marketing on real profit drivers.",
    loadingTitle: "Loading Product Profitability Ranking...",
    loadingDesc: "Ranking catalog net margins, revenue tiers, and profit champions.",
  },
  "/app/profit-leakage-detector": {
    title: "Profit Leakage Detector",
    subtitle: "Catalog-level counterpart to per-discount analysis: combines discounts, transaction fees, and returns to flag products with negative or marginal net profit.",
    loadingTitle: "Loading Profit Leakage Detector...",
    loadingDesc: "Combining product discounts, transaction fees, return losses, and net margins.",
  },
  "/app/profit-leakage": {
    title: "Profit Leakage Detector",
    subtitle: "Catalog-level counterpart to per-discount analysis: combines discounts, transaction fees, and returns to flag products with negative or marginal net profit.",
    loadingTitle: "Loading Profit Leakage Detector...",
    loadingDesc: "Combining product discounts, transaction fees, return losses, and net margins.",
  },
  "/app/sales-forecasting": {
    title: "AI Sales Forecasting",
    subtitle: "Predict future product sales, revenue, and net profit for custom discount campaigns with full current cost deduction.",
    loadingTitle: "Loading AI Sales Forecasting...",
    loadingDesc: "Syncing current product costs, hidden cost deductions, and demand baselines.",
  },
  "/app/ai-sales-forecasting": {
    title: "AI Sales Forecasting",
    subtitle: "Predict future product sales, revenue, and net profit for custom discount campaigns with full current cost deduction.",
    loadingTitle: "Loading AI Sales Forecasting...",
    loadingDesc: "Syncing current product costs, hidden cost deductions, and demand baselines.",
  },
  "/app/discount-impact-analyzer": {
    title: "Discount Impact Analyzer",
    subtitle: "Simulate discount depth, protect unit margins, and calculate required break-even volume surges.",
    loadingTitle: "Loading Discount Impact Analyzer...",
    loadingDesc: "Analyzing regular margins, post-discount net profits, and discount sensitivity curves.",
  },
  "/app/discount-analyzer": {
    title: "Discount Impact Analyzer",
    subtitle: "Simulate discount depth, protect unit margins, and calculate required break-even volume surges.",
    loadingTitle: "Loading Discount Impact Analyzer...",
    loadingDesc: "Analyzing regular margins, post-discount net profits, and discount sensitivity curves.",
  },
  "/app/supplier-cost-tracker": {
    title: "Supplier Cost Tracker",
    subtitle: "Track changes in supplier and product wholesale costs, audit historical price shifts, and eliminate silent margin drift.",
    loadingTitle: "Loading Supplier Cost Tracker...",
    loadingDesc: "Analyzing wholesale cost shifts, supplier price histories, and margin drift curves.",
  },
  "/app/supplier-tracker": {
    title: "Supplier Cost Tracker",
    subtitle: "Track changes in supplier and product wholesale costs, audit historical price shifts, and eliminate silent margin drift.",
    loadingTitle: "Loading Supplier Cost Tracker...",
    loadingDesc: "Analyzing wholesale cost shifts, supplier price histories, and margin drift curves.",
  },
  "/app/inventory-profit-intelligence": {
    title: "Inventory Profit Intelligence",
    subtitle: "Connect inventory stock levels to true net profitability, highlight trapped working capital in low-ranking products, and calculate GMROI.",
    loadingTitle: "Loading Inventory Profit Intelligence...",
    loadingDesc: "Analyzing stock levels, trapped working capital, and inventory turnover efficiency.",
  },
  "/app/inventory-intelligence": {
    title: "Inventory Profit Intelligence",
    subtitle: "Connect inventory stock levels to true net profitability, highlight trapped working capital in low-ranking products, and calculate GMROI.",
    loadingTitle: "Loading Inventory Profit Intelligence...",
    loadingDesc: "Analyzing stock levels, trapped working capital, and inventory turnover efficiency.",
  },
  "/app/automated-profit-reports": {
    title: "Automated Profit Reports",
    subtitle: "Standing financial intelligence statements delivering daily, weekly, and monthly true net profit visibility across all 6 cost waterfall items.",
    loadingTitle: "Loading Automated Profit Reports...",
    loadingDesc: "Reconciling gross sales, operating cost pools, and actual net cash profit.",
  },
  "/app/business-improve-recommend": {
    title: "AI Business Recommendations",
    subtitle: "Actionable, 5-pillar profitability recommendations synthesized from Profit, Cost, Pricing, Competitor, and Forecasting intelligence.",
    loadingTitle: "Loading AI Business Recommendations...",
    loadingDesc: "Synthesizing profit, cost, pricing, competitor, and forecasting signals into actionable steps.",
  },
  "/app/profit-reports": {
    title: "Automated Profit Reports",
    subtitle: "Standing financial intelligence statements delivering daily, weekly, and monthly true net profit visibility across all 6 cost waterfall items.",
    loadingTitle: "Loading Automated Profit Reports...",
    loadingDesc: "Reconciling gross sales, operating cost pools, and actual net cash profit.",
  },
  "/app/billing": {
    title: "Billing & Plans",
    subtitle: "Choose the MarginPilot AI plan that fits your catalog size, profit intelligence needs, and growth stage.",
    loadingTitle: "Loading Billing & Plans...",
    loadingDesc: "Checking your active Shopify subscription and available MarginPilot AI tiers.",
  },
};

export const loader = async ({ request }) => {
  await authenticate.admin(request);

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

const IS_EXTERNAL_LINK_REGEX = /^(?:[a-z][a-z\d+.-]*:|\/\/)/;

// eslint-disable-next-line react/prop-types
function PolarisLink({ children, url = "", external, ref, ...rest }) {
  if (external || IS_EXTERNAL_LINK_REGEX.test(url)) {
    return (
      <a href={url} ref={ref} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    );
  }

  return (
    <Link to={url} ref={ref} {...rest}>
      {children}
    </Link>
  );
}

export default function App() {
  const { apiKey } = useLoaderData();
  const navigation = useNavigation();
  const isNavigating = navigation.state === "loading";
  const targetPath = navigation.location?.pathname || "";
  const targetMeta = PAGE_META[targetPath] || {
    title: "Loading Page...",
    subtitle: "Fetching store catalog, pricing matrix, and inventory data.",
    loadingTitle: "Loading Page...",
    loadingDesc: "Fetching store catalog, pricing matrix, and inventory data.",
  };

  return (
    <ShopifyAppProvider apiKey={apiKey}>
      <PolarisAppProvider i18n={enTranslations} linkComponent={PolarisLink}>
        {/* Shopify App Bridge Navigation Elements for Left Sidebar */}
        <s-app-nav>
          <s-link href="/app" rel="home">Home</s-link>
          <s-link href="/app/analytics">Store Analytics</s-link>
          <s-link href="/app/profit-calculator">AI Profit Calculator</s-link>
          <s-link href="/app/hidden-cost-detector">Hidden Cost Detector</s-link>
          <s-link href="/app/profit-leakage-detector">Profit Leakage Detector</s-link>
          <s-link href="/app/smart-pricing-advisor">Smart Pricing Advisor</s-link>
          <s-link href="/app/competitor-price-intelligence">Competitor Price Intelligence</s-link>
          <s-link href="/app/product-profitability-ranking">Product Profitability Ranking</s-link>
          <s-link href="/app/discount-impact-analyzer">Discount Impact Analyzer</s-link>
          <s-link href="/app/sales-forecasting">AI Sales Forecasting</s-link>
          <s-link href="/app/supplier-cost-tracker">Supplier Cost Tracker</s-link>
          <s-link href="/app/inventory-profit-intelligence">Inventory Profit Intelligence</s-link>
          <s-link href="/app/business-improve-recommend">AI Business Recommendations</s-link>
          <s-link href="/app/automated-profit-reports">Automated Profit Reports</s-link>
          <s-link href="/app/billing">Billing & Plans</s-link>
        </s-app-nav>

        <ui-nav-menu>
          <a href="/app" rel="home">Home</a>
          <a href="/app/analytics">Store Analytics</a>
          <a href="/app/profit-calculator">AI Profit Calculator</a>
          <a href="/app/hidden-cost-detector">Hidden Cost Detector</a>
          <a href="/app/profit-leakage-detector">Profit Leakage Detector</a>
          <a href="/app/smart-pricing-advisor">Smart Pricing Advisor</a>
          <a href="/app/competitor-price-intelligence">Competitor Price Intelligence</a>
          <a href="/app/product-profitability-ranking">Product Profitability Ranking</a>
          <a href="/app/discount-impact-analyzer">Discount Impact Analyzer</a>
          <a href="/app/sales-forecasting">AI Sales Forecasting</a>
          <a href="/app/supplier-cost-tracker">Supplier Cost Tracker</a>
          <a href="/app/inventory-profit-intelligence">Inventory Profit Intelligence</a>
          <a href="/app/business-improve-recommend">AI Business Recommendations</a>
          <a href="/app/automated-profit-reports">Automated Profit Reports</a>
          <a href="/app/billing">Billing & Plans</a>
        </ui-nav-menu>

        <TopRightToastManager />

        {isNavigating ? (
          <Page title={targetMeta.title} subtitle={targetMeta.subtitle}>
            <Box paddingInline={{ xs: "400", sm: "0" }}>
              <PageLoadingState
                title={targetMeta.loadingTitle}
                description={targetMeta.loadingDesc}
              />
            </Box>
          </Page>
        ) : (
          <Outlet />
        )}
      </PolarisAppProvider>
    </ShopifyAppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
