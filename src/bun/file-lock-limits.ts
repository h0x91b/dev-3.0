export const LOCK_TIMEOUT_MS = 5_000;
// Extra acquisition attempts after a timeout. Under real contention (several
// agents, pollers and CLI mutators on one file) a single 5s window is
// occasionally lost, and the caller sees a hard failure for a purely transient
// queue. Retrying keeps the per-attempt deadline short, so a genuinely stuck
// holder still fails fast-ish and is visible as a warning per attempt — which
// simply raising the timeout would hide.
export const LOCK_RETRIES = 2;
/** How long a caller with the default options waits before it fails. */
export const LOCK_PATIENCE_MS = LOCK_TIMEOUT_MS * (1 + LOCK_RETRIES);
