import type { StatusLineSegmentMode } from "../shared/rate-limits";

/**
 * The exact argv the app writes into Claude's statusLine command (`rate-limit-monitor.ts`).
 * Only these take the compiled CLI's fast path; any other spelling goes through the full router.
 */
export function claudeStatusLineFastPath(argv: readonly string[]): StatusLineSegmentMode | null {
	if (argv[0] !== "statusline") return null;
	if (argv.length === 1) return "usage";
	if (argv.length === 2 && argv[1] === "--account") return "account";
	if (argv.length === 2 && argv[1] === "--capture-only") return "hidden";
	return null;
}
