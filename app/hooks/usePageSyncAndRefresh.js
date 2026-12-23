import { useEffect, useRef, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { RefreshIcon } from "@shopify/polaris-icons";

/**
 * Provides working Sync Store and Refresh Page actions for Polaris <Page> secondaryActions.
 * - Sync Store: posts `intent=log_sync` to the route action and revalidates loader data.
 * - Refresh: performs a full browser reload of the current page (preserving Shopify embedded context).
 */
export function usePageSyncAndRefresh({
  syncLabel = "Sync Store",
  refreshLabel = "Refresh",
  syncToast = "Store data synced & refreshed",
  onRefresh,
} = {}) {
  const fetcher = useFetcher();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();

  const activeModeRef = useRef(null);
  const hasStartedRef = useRef(false);
  const [activeMode, setActiveMode] = useState(null);

  const isSyncing = activeMode === "sync";
  const isRefreshing = activeMode === "refresh";
  const isBusy =
    fetcher.state !== "idle" || revalidator.state === "loading" || isRefreshing;

  useEffect(() => {
    if (!activeModeRef.current) return;

    if (fetcher.state !== "idle" || revalidator.state === "loading") {
      hasStartedRef.current = true;
      return;
    }

    if (hasStartedRef.current && fetcher.state === "idle" && revalidator.state === "idle") {
      activeModeRef.current = null;
      hasStartedRef.current = false;
      setActiveMode(null);

      if (shopify?.toast?.show) {
        shopify.toast.show(syncToast);
      }
    }
  }, [fetcher.state, revalidator.state, shopify, syncToast]);

  useEffect(() => {
    const preventSyncInterruption = (event) => {
      if (activeModeRef.current !== "sync") return;
      event.preventDefault();
      event.returnValue = "";
    };

    const preventRefreshShortcut = (event) => {
      if (activeModeRef.current !== "sync") return;
      const isRefreshKey =
        event.key === "F5" ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r");
      if (isRefreshKey) {
        event.preventDefault();
        event.stopPropagation();
        if (shopify?.toast?.show) {
          shopify.toast.show(
            "Sync is in progress. Refresh is disabled until syncing finishes.",
            { isError: true }
          );
        }
      }
    };

    window.addEventListener("beforeunload", preventSyncInterruption);
    window.addEventListener("keydown", preventRefreshShortcut, { capture: true });
    return () => {
      window.removeEventListener("beforeunload", preventSyncInterruption);
      window.removeEventListener("keydown", preventRefreshShortcut, { capture: true });
    };
  }, [shopify]);

  const handleSync = () => {
    if (isBusy) return;
    activeModeRef.current = "sync";
    hasStartedRef.current = false;
    setActiveMode("sync");
    fetcher.submit({ intent: "log_sync" }, { method: "post" });
  };

  const handleRefresh = async () => {
    if (isBusy || isSyncing || isRefreshing) return;
    activeModeRef.current = "refresh";
    hasStartedRef.current = false;
    setActiveMode("refresh");

    if (typeof onRefresh === "function") {
      onRefresh();
    }

    try {
      const url = new URL(window.location.href);
      const shop = shopify?.config?.shop;
      const host = shopify?.config?.host;

      if (shop && !url.searchParams.get("shop")) {
        url.searchParams.set("shop", shop);
      }
      if (host && !url.searchParams.get("host")) {
        url.searchParams.set("host", host);
      }
      if ((shop || host) && !url.searchParams.get("embedded")) {
        url.searchParams.set("embedded", "1");
      }

      if (typeof shopify?.idToken === "function") {
        const token = await shopify.idToken();
        if (token) {
          url.searchParams.set("id_token", token);
        }
      }

      window.location.replace(url.toString());
    } catch {
      window.location.reload();
    }
  };

  const syncAction = {
    content: isSyncing ? "Syncing..." : syncLabel,
    icon: RefreshIcon,
    loading: isSyncing,
    disabled: isBusy && !isSyncing,
    onAction: handleSync,
  };

  const refreshAction = {
    content: isRefreshing ? "Refreshing..." : refreshLabel,
    icon: RefreshIcon,
    loading: isRefreshing,
    disabled: isBusy && !isRefreshing,
    onAction: handleRefresh,
  };

  return {
    isSyncing,
    isRefreshing,
    handleSync,
    handleRefresh,
    syncAction,
    refreshAction,
  };
}
