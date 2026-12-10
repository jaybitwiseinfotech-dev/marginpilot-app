import { useEffect, useRef, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { RefreshIcon } from "@shopify/polaris-icons";

/**
 * Provides working Sync Store and Refresh Page actions for Polaris <Page> secondaryActions.
 * - Sync Store: posts `intent=log_sync` to the route action and revalidates loader data.
 * - Refresh: reloads the current page without logging a sync event.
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

  const isBusy = fetcher.state !== "idle" || revalidator.state === "loading";
  const isSyncing = activeMode === "sync";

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

  const handleRefresh = () => {
    if (isBusy || isSyncing) return;
    if (typeof onRefresh === "function") {
      onRefresh();
    }
    window.location.reload();
  };

  const syncAction = {
    content: isSyncing ? "Syncing..." : syncLabel,
    icon: RefreshIcon,
    loading: isSyncing,
    disabled: isBusy && !isSyncing,
    onAction: handleSync,
  };

  const refreshAction = {
    content: refreshLabel,
    icon: RefreshIcon,
    disabled: isBusy || isSyncing,
    onAction: handleRefresh,
  };

  return {
    isSyncing,
    handleSync,
    handleRefresh,
    syncAction,
    refreshAction,
  };
}
