import type { ParsedArgs } from "./args";
import { exitUsage } from "./output";

export function rejectUnknownFlags(args: ParsedArgs, allowed: readonly string[]): void {
	const allowedSet = new Set(allowed);
	const unknown = Object.keys(args.flags).filter((flag) => !allowedSet.has(flag));
	if (unknown.length === 0) return;

	const formatted = unknown.map((flag) => `--${flag}`).join(", ");
	exitUsage(`Unknown option${unknown.length === 1 ? "" : "s"}: ${formatted}\n${unknown.map((flag) => flagHint(flag, allowed)).join("\n")}`);
}

/** Refuse a leftover word next to a switch, where ignoring it would act on something other than what was named. */
export function rejectWordsWith(args: ParsedArgs, flag: string): void {
	if (flag in args.flags && args.positional.length > 0) {
		exitUsage(`--${flag} takes no value or other argument (got "${args.positional[0]}").`);
	}
}

/** Names agents reach for that differ from the real flag by more than a typo. */
const OTHER_NAMES: Record<string, readonly string[]> = {
	"final-reply": ["resolve"],
	resolves: ["resolve"],
	body: ["description", "message", "reply"],
	text: ["message", "reply", "description"],
	remind: ["remind-me-in"],
};

function editDistance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
		row = next;
	}
	return row[b.length];
}

/** The flag that was meant, when one is close enough; otherwise every flag the command takes. */
function flagHint(flag: string, allowed: readonly string[]): string {
	const shortened = flag.length > 2 ? allowed.filter((name) => name.startsWith(flag)) : [];
	const known = OTHER_NAMES[flag]?.find((name) => allowed.includes(name)) ?? (shortened.length === 1 ? shortened[0] : undefined);
	const [closest] = allowed.map((name) => ({ name, distance: editDistance(flag, name) })).sort((a, b) => a.distance - b.distance);
	const meant = known ?? (closest && closest.distance <= Math.max(1, Math.floor(flag.length / 3)) ? closest.name : null);
	if (meant) return `Did you mean --${meant}?`;
	return allowed.length > 0 ? `This command takes: ${allowed.map((name) => `--${name}`).join(", ")}.` : "This command takes no options.";
}
