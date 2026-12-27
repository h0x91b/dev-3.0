/**
 * Which functions a thread was in during a stall: the engine's own sampler looks at the calling thread's stack a few
 * dozen times a second, and the loop monitor asks for the result on each tick. It sees work no breadcrumb names, and a
 * synchronous call that waits for the disk just as well as one that computes. Names of functions only, for the local log.
 * decisions/2026/12/27/functions-named-in-a-stall.md
 */
import { BUILD_CHANNEL } from "../shared/build-info.generated";

/** The thread everything waits for. */
export const SAMPLE_MAIN_MS = 20;
/** One of up to 32 chat workers: a stall holds up its own chats only. */
export const SAMPLE_WORKER_MS = 50;
const MAX_STACKS = 3;
const MAX_NAMES = 5;
const MAX_NAME_CHARS = 60;

interface Trace { frames: { name: string }[] }
interface Sampler {
	profile(work: () => Promise<void>, everyMicroseconds: number): unknown;
	startSamplingProfiler(): void;
	samplingProfilerStackTraces(): { traces: Trace[] };
}

export interface StallFunctions {
	/** How often the thread was seen in JavaScript or a call from it. Far below `due`: it had no core, or nothing to run. */
	samples: number;
	due: number;
	/** The innermost function first, then who called it. */
	functions: { at: string; samples: number }[];
}

/** On in Canary and dev builds until it has run there for real: `DEV3_STALL_FUNCTIONS` says otherwise, `1` or `0`. */
export function stallFunctionsOn(channel: string = BUILD_CHANNEL, choice = process.env.DEV3_STALL_FUNCTIONS): boolean {
	return choice === "1" || (choice !== "0" && (channel === "canary" || channel === "dev"));
}

export function namedStacks(traces: readonly Trace[]): StallFunctions["functions"] {
	const seen = new Map<string, number>();
	for (const { frames } of traces) {
		const names = frames.map(({ name }) => name).filter((name, index, all) => name && name !== "(anonymous function)" && name !== all[index - 1]);
		const at = names.slice(0, MAX_NAMES).map((name) => name.slice(0, MAX_NAME_CHARS)).join(" < ") || "unnamed";
		seen.set(at, (seen.get(at) ?? 0) + 1);
	}
	return [...seen].sort((a, b) => b[1] - a[1]).slice(0, MAX_STACKS).map(([at, samples]) => ({ at, samples }));
}

export type TakeStallFunctions = (stallMs: number | null) => StallFunctions | undefined;

/** Samples the calling thread from here on. What it returns empties the sampler, and says what it saw when given a stall. */
export async function sampleThisThread(everyMs: number): Promise<TakeStallFunctions | null> {
	if (!stallFunctionsOn()) return null;
	try {
		const sampler = (await import("bun:jsc")) as unknown as Sampler;
		// The only way to set the interval; the sampler's own is 1 ms.
		await sampler.profile(async () => {}, everyMs * 1_000);
		sampler.startSamplingProfiler();
		return (stallMs) => {
			const { traces } = sampler.samplingProfilerStackTraces();
			return stallMs === null ? undefined : { samples: traces.length, due: Math.round(stallMs / everyMs), functions: namedStacks(traces) };
		};
	} catch {
		return null;
	}
}
