/**
 * The exact argv the app writes into Claude's statusLine command (`rate-limit-monitor.ts`).
 * Only these take the compiled CLI's fast path; any other spelling goes through the full router.
 */
export function claudeStatusLineFastPath(argv: readonly string[]): { account: boolean } | null {
	if (argv[0] !== "statusline") return null;
	if (argv.length === 1) return { account: false };
	if (argv.length === 2 && argv[1] === "--account") return { account: true };
	return null;
}
