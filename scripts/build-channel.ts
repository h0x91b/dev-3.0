/**
 * The channel a bundle is built for is told twice: to `generate-build-info.ts`, which bakes it into the code, and to
 * Electrobun. What Canary alone turns on goes by the baked one, so the two must never differ.
 */
export function channelMismatch(baked: string, args: readonly string[]): string | null {
	if (args[0] !== "build" || !baked) return null;
	const at = args.findIndex((arg) => arg === "--env" || arg === "--channel");
	const env = args.find((arg) => /^--(env|channel)=/.test(arg))?.split("=")[1] ?? (at >= 0 ? args[at + 1] : undefined) ?? "dev";
	return env === baked ? null : `The code was made for the ${baked} channel and the bundle for ${env}: run scripts/generate-build-info.ts with --channel=${env}`;
}
