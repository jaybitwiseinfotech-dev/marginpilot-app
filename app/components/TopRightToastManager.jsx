import { useEffect, useState, useCallback, useRef } from "react";
import { BlockStack, Box, Text } from "@shopify/polaris";

const DEFAULT_DURATION = 3500;

export function showTopRightToast(message, options = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("marginpilot:toast", {
      detail: { message, options },
    }),
  );
}

export default function TopRightToastManager() {
  const [toasts, setToasts] = useState([]);
  const idCounter = useRef(0);

  const addToast = useCallback((message, options = {}) => {
    if (!message) return;
    const id = ++idCounter.current;
    const duration =
      typeof options?.duration === "number" && options.duration > 0
        ? options.duration
        : DEFAULT_DURATION;
    const isError = Boolean(options?.isError);

    setToasts((prev) => [...prev.slice(-3), { id, message: String(message), isError }]);

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, duration);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleCustomToast = (event) => {
      const { message, options } = event.detail || {};
      addToast(message, options);
    };

    window.addEventListener("marginpilot:toast", handleCustomToast);

    let originalShow = null;
    const toastObj = window.shopify?.toast;
    if (toastObj && typeof toastObj.show === "function") {
      try {
        originalShow = toastObj.show;
        toastObj.show = (message, options) => {
          addToast(message, options);
        };
      } catch {
        originalShow = null;
      }
    }

    return () => {
      window.removeEventListener("marginpilot:toast", handleCustomToast);
      if (originalShow && window.shopify?.toast) {
        try {
          window.shopify.toast.show = originalShow;
        } catch {
          // ignore if non-configurable
        }
      }
    };
  }, [addToast]);

  if (toasts.length === 0) return null;

  return (
    <Box
      position="fixed"
      insetBlockStart="400"
      insetInlineEnd="500"
      zIndex="900"
      aria-live="polite"
    >
      <BlockStack gap="200" inlineAlign="end">
        {toasts.map((toast) => (
          <Box
            key={toast.id}
            role="status"
            background={toast.isError ? "bg-fill-critical" : "bg-fill-inverse"}
            color="text-inverse"
            paddingBlock="250"
            paddingInline="400"
            borderRadius="full"
            shadow="400"
            maxWidth="380px"
          >
            <Text as="span" variant="bodySm" fontWeight="medium" tone="text-inverse">
              {toast.message}
            </Text>
          </Box>
        ))}
      </BlockStack>
    </Box>
  );
}
