import { useEffect, useState } from "react";
import { Box, InlineStack, Text, Badge, Button, Icon, Banner } from "@shopify/polaris";
import { ChartVerticalFilledIcon, RefreshIcon } from "@shopify/polaris-icons";
import ProfitCalculator from "./pages/ProfitCalculator";
import HiddenCostDetector from "./pages/HiddenCostDetector";
import ProfitLeakageDetector from "./pages/ProfitLeakageDetector";
import ProductProfitabilityRanking from "./pages/ProductProfitabilityRanking";
import SmartPricingAdvisor from "./pages/SmartPricingAdvisor";
import CompetitorPriceIntelligence from "./pages/CompetitorPriceIntelligence";
import SalesForecasting from "./pages/SalesForecasting";
import DiscountImpactAnalyzer from "./pages/DiscountImpactAnalyzer";
import SupplierCostTracker from "./pages/SupplierCostTracker";
import InventoryProfitIntelligence from "./pages/InventoryProfitIntelligence";
import AIBusinessRecommendations from "./pages/AIBusinessRecommendations";
import AutomatedProfitReports from "./pages/AutomatedProfitReports";
import Analytics from "./pages/Analytics";
import Dashboard from "./pages/Dashboard";

export default function App() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [syncBlockedWarning, setSyncBlockedWarning] = useState(false);
  const [syncStatus, setSyncStatus] = useState(null);

  useEffect(() => {
    if (!isSyncing) {
      return;
    }

    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "Sync is in progress. Please do not refresh or leave the page.";
      return event.returnValue;
    };

    const handleKeyDown = (event) => {
      const isRefreshKey =
        event.key === "F5" ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r");
      if (isRefreshKey) {
        event.preventDefault();
        event.stopPropagation();
        setSyncBlockedWarning(true);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [isSyncing]);

  const handleSync = async () => {
    if (isSyncing || isRefreshing) return;
    setIsSyncing(true);
    setSyncStatus(null);
    const activeTabLabel =
      tabs.find((tab) => tab.id === activeTab)?.label || activeTab;
    const backendUrl =
      import.meta.env.VITE_BACKEND_URL || "http://localhost:3000";
    const defaultShop =
      import.meta.env.VITE_DEFAULT_SHOP || "my-test-store.myshopify.com";

    try {
      const [response] = await Promise.all([
        fetch(`${backendUrl}/api/dashboard/activity`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shop: defaultShop,
            module: activeTab,
            moduleLabel: activeTabLabel,
            action: "manual_sync",
            title: `Synced ${activeTabLabel} & refreshed store data`,
            severity: "success",
          }),
        }),
        new Promise((resolve) => setTimeout(resolve, 400)),
      ]);

      if (!response.ok) {
        throw new Error(`Sync failed with status ${response.status}`);
      }

      setSyncStatus({
        tone: "success",
        message: `${activeTabLabel} synced and refreshed.`,
      });
    } catch {
      setSyncStatus({
        tone: "warning",
        message: `${activeTabLabel} refreshed locally (backend sync unavailable).`,
      });
    } finally {
      setRefreshKey((k) => k + 1);
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    if (!syncStatus) return;
    const timer = setTimeout(() => setSyncStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [syncStatus]);

  const handleRefresh = () => {
    if (isSyncing || isRefreshing) return;
    setIsRefreshing(true);
    setRefreshKey((k) => k + 1);
    setTimeout(() => setIsRefreshing(false), 300);
  };

  const tabs = [
    { id: "dashboard", label: "Dashboard" },
    { id: "analytics", label: "Store Analytics" },
    { id: "profit-calculator", label: "AI Profit Calculator" },
    { id: "hidden-cost-detector", label: "Hidden Cost Detector" },
    { id: "profit-leakage-detector", label: "Profit Leakage Detector" },
    { id: "profit-reports", label: "Automated Profit Reports" },
    { id: "supplier-cost-tracker", label: "Supplier Cost Tracker" },
    { id: "inventory-profit", label: "Inventory Profit Intelligence" },
    { id: "business-recommendations", label: "AI Business Recommendations" },
    { id: "profitability-ranking", label: "Product Profitability Ranking" },
    { id: "sales-forecasting", label: "AI Sales Forecasting" },
    { id: "discount-impact-analyzer", label: "Discount Impact Analyzer" },
    { id: "smart-pricing-advisor", label: "Smart Pricing Advisor" },
    { id: "competitor-pricing", label: "Competitor Intelligence" },
  ];

  return (
    <Box minHeight="100vh" background="bg-surface-secondary">
      <Box
        as="div"
        background="bg-surface"
        borderBlockEndWidth="025"
        borderColor="border"
        paddingBlock="300"
        paddingInline="600"
      >
        <InlineStack align="space-between" blockAlign="center" gap="400" wrap>
          <InlineStack gap="200" blockAlign="center" wrap={false}>
            <Icon source={ChartVerticalFilledIcon} tone="success" />
            <Text as="span" variant="headingMd" fontWeight="bold">
              MarginPilot AI
            </Text>
            <Badge tone="success">Standalone Mode</Badge>
          </InlineStack>

          <InlineStack gap="200" blockAlign="center" wrap={false}>
            <Button
              size="slim"
              icon={RefreshIcon}
              loading={isSyncing}
              disabled={isRefreshing}
              onClick={handleSync}
            >
              {isSyncing ? "Syncing..." : "Sync Store"}
            </Button>
            <Button
              size="slim"
              icon={RefreshIcon}
              loading={isRefreshing}
              disabled={isSyncing}
              onClick={handleRefresh}
            >
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </Button>
          </InlineStack>

          <InlineStack gap="200" wrap>
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <Button
                  key={tab.id}
                  size="slim"
                  variant={isActive ? "primary" : "secondary"}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </Button>
              );
            })}
          </InlineStack>
        </InlineStack>
      </Box>

      {syncBlockedWarning && isSyncing && (
        <Box paddingInline="600" paddingBlockStart="300">
          <Banner
            tone="warning"
            title="Sync in progress — refresh interrupted"
            onDismiss={() => setSyncBlockedWarning(false)}
          >
            <p>
              Page refresh and hard refresh are blocked while syncing is running. Please wait until
              sync finishes.
            </p>
          </Banner>
        </Box>
      )}

      {syncStatus && !isSyncing && (
        <Box paddingInline="600" paddingBlockStart="300">
          <Banner
            tone={syncStatus.tone}
            title={syncStatus.message}
            onDismiss={() => setSyncStatus(null)}
          />
        </Box>
      )}

      <Box key={refreshKey} paddingBlock="400">
        {activeTab === "dashboard" && (
          <Dashboard onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "analytics" && (
          <Analytics onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "profit-calculator" && <ProfitCalculator />}
        {activeTab === "hidden-cost-detector" && <HiddenCostDetector />}
        {activeTab === "profit-reports" && (
          <AutomatedProfitReports onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "supplier-cost-tracker" && (
          <SupplierCostTracker onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "inventory-profit" && (
          <InventoryProfitIntelligence onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "business-recommendations" && (
          <AIBusinessRecommendations onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "profit-leakage-detector" && (
          <ProfitLeakageDetector onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "profitability-ranking" && <ProductProfitabilityRanking />}
        {activeTab === "sales-forecasting" && (
          <SalesForecasting onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "discount-impact-analyzer" && (
          <DiscountImpactAnalyzer onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
        {activeTab === "smart-pricing-advisor" && <SmartPricingAdvisor />}
        {activeTab === "competitor-pricing" && (
          <CompetitorPriceIntelligence onNavigate={(tabId) => setActiveTab(tabId)} />
        )}
      </Box>
    </Box>
  );
}
