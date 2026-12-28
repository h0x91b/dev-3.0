/** The browser moved an observer's news to the next frame. Nothing failed, so it is no fault to count or show. */
const BENIGN = new Set(["ResizeObserver loop completed with undelivered notifications.", "ResizeObserver loop limit exceeded"]);

export const isBenignError = (message: string): boolean => BENIGN.has(message);
