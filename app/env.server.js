const rawBackendUrl = process.env.BACKEND_URL || "http://localhost:5000";

export const BACKEND_URL = rawBackendUrl.replace(/\/+$/, "");

/**
 * Server-side fetch wrapper for calling the MarginPilot Express backend.
 */
export function backendFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (process.env.INTERNAL_API_SECRET && !headers.has("x-internal-secret")) {
    headers.set("x-internal-secret", process.env.INTERNAL_API_SECRET);
  }
  return fetch(url, { ...options, headers });
}

