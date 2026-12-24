import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { skipCleanText } from "../../../../scripts/build-harness-chunk";

type CleanUp = (text: string) => string;

const PI_SOURCE = resolve(import.meta.dirname, "../../../../node_modules/@earendil-works/pi-ai/dist/utils/sanitize-unicode.js");
/** pi's own file, printed by the bundler that builds the chunk. */
const shipped = transformSync(readFileSync(PI_SOURCE, "utf8"), { format: "esm", target: "esnext" }).code;
const load = (code: string) => new Function(`${code.replace(/export \{[^}]*\};?/, "")}\nreturn sanitizeSurrogates;`)() as CleanUp;

const HIGH = "\uD83D";
const LOW = "\uDE48";

describe("pi's clean-up of broken characters in the chunk", () => {
	const before = load(shipped);
	const after = load(skipCleanText(shipped));

	it("answers what pi answers for every order of whole and broken characters", () => {
		const parts = ["a", "ы", HIGH, LOW, "🙈", "\uFFFD"];
		let texts = [""];
		let compared = 0;
		for (let length = 0; length <= 5; length++) {
			for (const text of texts) if (after(text) !== before(text)) throw new Error(`differs on ${JSON.stringify(text)}`);
			compared += texts.length;
			texts = texts.flatMap((text) => parts.map((part) => text + part));
		}
		expect(compared).toBe(9331);
	});

	it("still drops a broken character, and only it", () => {
		expect(after(`Привет ${HIGH} мир 🙈${LOW}`)).toBe("Привет  мир 🙈");
	});

	it("never runs the regex over whole text", () => {
		const text = Object.assign(Object("Привет, мир 🙈"), { replace: () => { throw new Error("the regex ran"); } }) as string;
		expect(String(after(text))).toBe("Привет, мир 🙈");
		expect(() => before(text)).toThrow("the regex ran");
	});

	it("fails the build when a pi upgrade changes the function", () => {
		expect(() => skipCleanText(shipped.replace("return text.replace", "return text .replace"))).toThrow("found 0");
		expect(() => skipCleanText(shipped + shipped)).toThrow("found 2");
	});
});
