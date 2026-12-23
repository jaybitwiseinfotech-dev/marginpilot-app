import { useEffect, useState, useCallback, useRef } from "react";
import { Box } from "@shopify/polaris";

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
  const timersRef = useRef(new Map());

  const dismissToast = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    (message, options = {}) => {
      if (!message) return;
      const id = ++idCounter.current;
      const duration =
        typeof options?.duration === "number" && options.duration > 0
          ? options.duration
          : DEFAULT_DURATION;
      const isError = Boolean(options?.isError);

      setToasts((prev) => [
        ...prev.slice(-3),
        { id, message: String(message), isError },
      ]);

      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, duration);
      timersRef.current.set(id, timer);
    },
    [],
  );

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

    const timers = timersRef.current;
    return () => {
      window.removeEventListener("marginpilot:toast", handleCustomToast);
      if (originalShow && window.shopify?.toast) {
        try {
          window.shopify.toast.show = originalShow;
        } catch {
          // ignore if non-configurable
        }
      }
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, [addToast]);

  if (toasts.length === 0) return null;

  return (
    <>
      <style>{`
        @keyframes mpToastSlideIn {
          from {
            opacity: 0;
            transform: translateY(-6px) scale(0.98);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        .mp-toast-close:hover {
          background-color: rgba(255, 255, 255, 0.14) !important;
          color: #ffffff !important;
        }
      `}</style>
      <Box
        aria-live="polite"
        style={{
          position: "fixed",
          top: "16px",
          right: "20px",
          zIndex: 9999,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end",
          gap: "10px",
          pointerEvents: "none",
        }}
      >
        {toasts.map((toast) => (
          <Box
            key={toast.id}
            role="status"
            style={{
              pointerEvents: "auto",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "11px 12px 11px 14px",
              borderRadius: "10px",
              minWidth: "240px",
              maxWidth: "420px",
              backgroundColor: toast.isError ? "#991b1b" : "#1a1a1a",
              border: toast.isError
                ? "1px solid rgba(254, 202, 202, 0.25)"
                : "1px solid rgba(255, 255, 255, 0.12)",
              boxShadow:
                "0 10px 25px -5px rgba(0, 0, 0, 0.28), 0 4px 10px -2px rgba(0, 0, 0, 0.16)",
              color: "#ffffff",
              fontFamily:
                'Inter, -apple-system, BlinkMacSystemFont, "San Francisco", "Segoe UI", Roboto, sans-serif',
              fontSize: "13px",
              fontWeight: 500,
              lineHeight: "1.4",
              animation: "mpToastSlideIn 0.18s ease-out forwards",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                width: "18px",
                height: "18px",
                borderRadius: "50%",
                backgroundColor: toast.isError
                  ? "rgba(254, 202, 202, 0.18)"
                  : "rgba(52, 211, 153, 0.18)",
                color: toast.isError ? "#fecaca" : "#34d399",
              }}
            >
              {toast.isError ? (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M8 4.5V8.5M8 11.25H8.007"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M3.5 8.5L6.5 11.5L12.5 5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>

            <span style={{ flex: 1, wordBreak: "break-word" }}>
              {toast.message}
            </span>

            <button
              type="button"
              className="mp-toast-close"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                width: "22px",
                height: "22px",
                marginLeft: "2px",
                padding: 0,
                border: "none",
                borderRadius: "6px",
                backgroundColor: "transparent",
                color: "rgba(255, 255, 255, 0.65)",
                cursor: "pointer",
                transition: "background-color 0.15s ease, color 0.15s ease",
              }}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </Box>
        ))}
      </Box>
    </>
  );
}
