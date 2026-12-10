const rawBackendUrl = process.env.BACKEND_URL || "http://localhost:5000";

export const BACKEND_URL = rawBackendUrl.replace(/\/+$/, "");
