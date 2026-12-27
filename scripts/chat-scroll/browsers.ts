/** The two browsers `measure.ts` drives: the system's web view (`webview.swift`) and Chromium, with one trackpad. */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/** One trackpad event: how far the content goes down, and the gesture and momentum phases it carries. */
export type WheelStep = [dy: number, phase: "none" | "began" | "changed" | "ended", momentum: "none" | "began" | "changed" | "ended"];

export interface Browser {
	eval<T = unknown>(js: string): Promise<T>;
	wheel(steps: WheelStep[]): Promise<void>;
	/** Where the pointer rests for the wheel. */
	aim(x: number, y: number): void;
	/** Presses at one point of the page, moves along the others and lets go. */
	drag(points: [number, number][]): Promise<void>;
	shot(path: string): Promise<void>;
	/** Fills a folder with pictures until it is called without one. WebKit only. */
	film?(folder?: string): Promise<void>;
	close(): Promise<void>;
}

export interface Size {
	width: number;
	height: number;
}

/** px per second a synthetic finger moves at. */
export const TOUCH_SPEED = 4000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A finger moving at up to `speed` px per event, then momentum decaying as macOS does. Positive goes back in history. */
export function flick(speed: number, fingers = 10, decay = 0.965): WheelStep[] {
	const steps: WheelStep[] = [[Math.sign(speed), "began", "none"]];
	for (let i = 1; i <= fingers; i++) steps.push([Math.round((speed * i) / fingers), "changed", "none"]);
	steps.push([0, "ended", "none"]);
	let left = speed;
	steps.push([Math.round(left), "none", "began"]);
	while (Math.abs((left *= decay)) >= 1) steps.push([Math.round(left), "none", "changed"]);
	steps.push([0, "none", "ended"]);
	return steps;
}

export async function openWebKit(url: string, size: Size): Promise<Browser> {
	const binary = join(process.env.TMPDIR ?? "/tmp", "dev3-chat-scroll-webview");
	const source = join(import.meta.dir, "webview.swift");
	if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs) {
		const built = Bun.spawnSync(["swiftc", "-O", source, "-o", binary]);
		if (built.exitCode !== 0) throw new Error(built.stderr.toString());
	}
	const child = Bun.spawn([binary, String(size.width), String(size.height)], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
	const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	void (async () => {
		let rest = "";
		const decoder = new TextDecoder();
		for await (const chunk of child.stdout) {
			const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
			rest = lines.pop() ?? "";
			for (const line of lines) {
				const answer = JSON.parse(line) as { id: number; ok: boolean; value?: unknown; error?: string };
				const call = waiting.get(answer.id);
				waiting.delete(answer.id);
				if (answer.ok) call?.resolve(answer.value);
				else call?.reject(new Error(answer.error));
			}
		}
	})();
	let id = 0;
	const send = <T>(message: object) => new Promise<T>((resolve, reject) => {
		waiting.set(++id, { resolve: resolve as (value: unknown) => void, reject });
		child.stdin.write(`${JSON.stringify({ id, ...message })}\n`);
		child.stdin.flush();
	});
	await send({ do: "open", url });
	let x = size.width / 2;
	let y = size.height / 3;
	return {
		aim: (toX, toY) => void ([x, y] = [toX, toY]),
		eval: (js) => send({ do: "eval", js: `return await (async () => { ${js} })()` }),
		wheel: (steps) => send({ do: "wheel", steps, x, y }),
		async drag(points) {
			await send({ do: "mouse", type: "move", x: points[0][0], y: points[0][1] });
			await sleep(300);
			await send({ do: "mouse", type: "down", x: points[0][0], y: points[0][1] });
			for (const [px, py] of points.slice(1)) {
				await send({ do: "mouse", type: "drag", x: px, y: py });
				await sleep(16);
			}
			const [lx, ly] = points[points.length - 1];
			await send({ do: "mouse", type: "up", x: lx, y: ly });
		},
		shot: (path) => send({ do: "shot", path }),
		film: (folder) => send({ do: "film", folder }),
		async close() {
			child.kill();
			await child.exited;
		},
	};
}

/** Chromium through playwright-core, which is no dependency of dev3: `PLAYWRIGHT_CORE` names the folder it is in. */
export async function openChromium(url: string, size: Size, touch = false): Promise<Browser> {
	const { chromium } = await import(join(process.env.PLAYWRIGHT_CORE ?? "playwright-core", process.env.PLAYWRIGHT_CORE ? "index.mjs" : ""));
	const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
	const context = await browser.newContext({ viewport: size, screen: touch ? size : { width: Math.max(size.width, 1280), height: size.height }, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await page.goto(url);
	let x = size.width / 2;
	let y = size.height / 3;
	return {
		aim: (toX, toY) => void ([x, y] = [toX, toY]),
		eval: (js) => page.evaluate(`(async () => { ${js} })()`),
		async wheel(steps) {
			if (touch) {
				const distance = steps.reduce((sum, [dy]) => sum + dy, 0);
				await cdp.send("Input.synthesizeScrollGesture", { x, y, yDistance: Math.round(distance), speed: TOUCH_SPEED, gestureSourceType: "touch", preventFling: false });
				return;
			}
			await page.mouse.move(x, y);
			for (const [dy] of steps) {
				if (dy) void cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: -dy });
				await sleep(8);
			}
		},
		async drag(points) {
			await page.mouse.move(...points[0]);
			await page.mouse.down();
			for (const point of points.slice(1)) {
				await page.mouse.move(...point);
				await sleep(16);
			}
			await page.mouse.up();
		},
		shot: (path) => page.screenshot({ path }),
		close: () => browser.close(),
	};
}
