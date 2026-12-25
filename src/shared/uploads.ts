/** The limit the UI states for one attached file, on every transport. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Where a browser page sends a file: raw body, `project` and `name` in the query. Its WebSocket takes 16 MB at most. */
export const UPLOAD_ROUTE = "/upload";
