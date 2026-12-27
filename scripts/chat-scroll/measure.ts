/**
 * Scrolls the seeded chat (`seed.ts`) and says on every frame how far the line in the middle of the view moved, and
 * how much of that the input explains. The rest is a jump. The acceptance numbers: no jump of 2 px, no stop of 200 ms.
 *
 *   DEV3_QA_SCOPE=seeded CODE=$(bun scripts/dev-web-code.ts) bun scripts/chat-scroll/measure.ts --browser webkit|chromium
 *     [--scenario slow,normal,fast,...] [--width 1280 --height 860] [--touch] [--out frames.json] [--shots folder] [--film folder]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Browser, flick, openChromium, openWebKit, TOUCH_SPEED } from "./browsers";
import { recorder, type Frame, type Trace } from "./recorder";

const { values: args } = parseArgs({ options: { browser: { type: "string", default: "webkit" }, scenario: { type: "string", default: "slow,normal,fast,down,keys,bar,arrows,search" }, width: { type: "string", default: "1280" }, height: { type: "string", default: "860" }, touch: { type: "boolean", default: false }, out: { type: "string" }, shots: { type: "string" }, film: { type: "string" }, task: { type: "string", default: "Long synthetic" } } });
const size = { width: Number(args.width), height: Number(args.height) };
const url = `http://localhost:${process.env.DEV3_PORT0}/?token=${process.env.CODE}&streamer=on&project=0da3f0a0-0000-4000-8000-000000000001`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Result {
	scenario: string;
	/** The largest movement no input explains, on one frame, and how many frames had one of 2 px or more. */
	worst: number;
	jumps: number;
	/** The sum of them. */
	moved: number;
	/** The longest time in ms the content stood still while input asked for more. */
	stop: number;
	/** The longest time between two frames. */
	frame: number;
	/** Messages that went by, and how far the content moved. */
	turns: number;
	distance: number;
	/** The most elements the transcript held. */
	nodes: number;
}

function note(result: Result, extra: number): void {
	if (Math.abs(extra) > Math.abs(result.worst)) result.worst = extra;
	if (Math.abs(extra) >= 2) result.jumps++;
	result.moved += Math.abs(extra);
}

function judge(scenario: string, { frames, turns, nodes }: Trace): Result {
	let pending = 0;
	let still = 0;
	const result: Result = { scenario, worst: 0, jumps: 0, moved: 0, stop: 0, frame: 0, turns, distance: 0, nodes };
	// Before the reader's first move the view follows the reply being written, line by line.
	const reading = scenario === "stream" ? Math.max(0, frames.findIndex((frame) => frame.input !== 0)) : 0;
	frames.forEach((frame, i) => {
		if (i < reading) return;
		pending += frame.input;
		const { move } = frame;
		// Up to all of the input may still be on its way, and WebKit may tell the page of it a frame after it moved.
		const early = frames[i + 1]?.input ?? 0;
		const low = Math.min(0, pending, pending + early);
		const high = Math.max(0, pending, pending + early);
		const extra = Math.abs(move - frame.input) <= 1 ? 0 : move < low - 1 ? move - low : move > high + 1 ? move - high : 0;
		frame.extra = extra;
		pending -= move - extra;
		result.distance += Math.abs(move);
		// A finger's scroll says nothing of its input: what goes backwards, or faster than it can, is a jump.
		if (args.touch) {
			const most = i ? (Math.max(34, frame.at - frames[i - 1].at) / 1000) * TOUCH_SPEED * 2 + 20 : 0;
			const forward = scenario === "down" ? -move : move;
			frame.extra = forward < -1 ? move : forward > most ? move - Math.sign(move) * most : 0;
		}
		note(result, frame.extra);
		const gap = i ? frame.at - frames[i - 1].at : 0;
		result.frame = Math.max(result.frame, gap);
		still = Math.abs(frame.input) > 2 && Math.abs(pending) > 30 && Math.abs(move) < 1 ? still + gap : 0;
		result.stop = Math.max(result.stop, still);
		// Nothing is on its way any more once the input rests.
		if (!frame.input && Math.abs(move) < 1) pending = 0;
	});
	for (const key of ["worst", "moved", "stop", "frame", "distance"] as const) result[key] = Math.round(result[key]);
	return result;
}

async function record(browser: Browser, scenario: string, act: () => Promise<void>): Promise<{ result: Result; frames: Frame[] }> {
	await browser.eval("window.__chatScroll.start()");
	await act();
	await sleep(500);
	const trace = await browser.eval<Trace>("return window.__chatScroll.stop()");
	return { result: judge(scenario, trace), frames: trace.frames };
}

const latest = async (browser: Browser) => {
	await browser.eval(`document.querySelector('[data-testid="harness-jump-latest"]')?.click()`);
	await sleep(1500);
};

async function main() {
	const browser = args.browser === "webkit" ? await openWebKit(url, size) : await openChromium(url, size, args.touch);
	const results: { result: Result; frames: Frame[] }[] = [];
	try {
		await sleep(5000);
		const opened = await browser.eval<{ first: number; steady: number; rows: number; screens: number; replies: number }>(`${recorder}; return await window.__chatScroll.open(${JSON.stringify(args.task)})`);
		console.log("open", JSON.stringify(opened));
		await sleep(1500);
		browser.aim(...(await browser.eval<[number, number]>("return window.__chatScroll.middle()")));
		console.log("settled", JSON.stringify(await browser.eval("return window.__chatScroll.size()")));
		const back = async (speed: number, flicks: number, rest: number, target: number, sign = 1) => {
			for (let i = 0; i < flicks; i++) {
				await browser.wheel(flick(sign * speed, 10, args.touch ? 0.9 : 0.965));
				await sleep(rest);
				if ((await browser.eval<number>("return window.__chatScroll.turns()")) >= target) break;
			}
		};
		const scenarios: Record<string, () => Promise<void>> = {
			slow: () => back(9, 25, 100, 1000),
			normal: () => back(70, 14, 120, 1000),
			fast: () => back(260, 12, 60, 1000),
			// 1,000 messages in one go.
			long: () => back(260, 80, 0, 1000),
			down: () => back(120, 12, 60, 1000, -1),
			keys: async () => {
				for (const key of ["PageUp", "PageUp", "PageUp", "Home", "Home", "Home"]) {
					await browser.eval(`window.__chatScroll.key(${JSON.stringify(key)})`);
					await sleep(700);
				}
			},
			bar: async () => {
				const at = await browser.eval<{ x: number; top: number; bottom: number }>("return window.__chatScroll.bar()");
				await browser.drag(Array.from({ length: 40 }, (_, i) => [at.x, at.bottom - ((at.bottom - at.top) * i) / 40] as [number, number]));
				await sleep(800);
			},
			// Momentum runs into the first message, and into it again.
			start: async () => {
				await browser.eval(`window.__chatScroll.key("Home")`);
				await sleep(1500);
				await back(90, 5, 100, 1000, -1);
				await back(150, 6, 100, 1000);
				await sleep(800);
				await back(60, 2, 100, 1000);
			},
			// A reply is written below a reader who goes back through the history, then below one who follows it.
			stream: async () => {
				await browser.eval("window.__chatScroll.stream(true)");
				await sleep(1500);
				await back(30, 10, 100, 1000);
				await sleep(500);
				await browser.eval("window.__chatScroll.stream(false)");
				await sleep(1000);
			},
			arrows: async () => {
				for (let i = 0; i < 12; i++) {
					await browser.eval("window.__chatScroll.previous()");
					await sleep(450);
				}
			},
		};
		for (const name of args.scenario.split(",")) {
			if (!scenarios[name]) continue;
			if (name !== "down") await latest(browser);
			if (args.film) {
				mkdirSync(join(args.film, name), { recursive: true });
				await browser.film?.(join(args.film, name));
			}
			const run = await record(browser, name, scenarios[name]);
			await browser.film?.();
			results.push(run);
			console.log(JSON.stringify(run.result));
			if (args.shots) {
				mkdirSync(args.shots, { recursive: true });
				await browser.shot(join(args.shots, `${args.browser}-${name}.png`));
			}
		}
		if (args.out) writeFileSync(args.out, JSON.stringify(results));
	} finally {
		await browser.close();
	}
	process.exit(0);
}
await main();
