import { readFileSync, rmSync } from "node:fs";
import { createBashTool, truncateTail } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { sampledBash } from "../../bash-output";

async function run(output: Buffer, exitCode = 0) {
	const bash = createBashTool(process.cwd(), { operations: { exec: async (_command, _cwd, { onData }) => {
		onData(output);
		return { exitCode };
	} } });
	const result = await sampledBash(bash).execute("test", { command: "example" });
	const path = result.details?.fullOutputPath;
	try {
		const text = result.content.map((block) => block.type === "text" ? block.text : "").join("");
		expect(text).toContain(path!);
		expect(readFileSync(path!).equals(output)).toBe(true);
		return { text, failed: result.isError };
	} finally {
		if (path) rmSync(path, { force: true });
	}
}

it("samples a successful command without cutting a character or losing the full log", async () => {
	const output = "first line\n" + "🙂".repeat(5_000) + "middle" + "🙂".repeat(6_000) + "last";
	const { text } = await run(Buffer.from(output));
	expect(text).toMatch(/first line.*middle.*last/s);
	expect(text).not.toContain("�");
	expect(Buffer.byteLength(text)).toBeLessThan(33 * 1024);
});

it("keeps the entire original error tail and the exit code on failure", async () => {
	const output = Array.from({ length: 5_000 }, (_, i) => `error ${i}: invalid argument\n`).join("");
	const { text, failed } = await run(Buffer.from(output), 1);
	expect(failed).toBe(true);
	expect(text.includes(truncateTail(output).content)).toBe(true);
	expect(text).toMatch(/exit.*1/);
});

it("uses space left by short lines for the end of a successful command", async () => {
	const output = "a\n".repeat(20_000) + "b\n".repeat(20_000) + "final detail\n" + "z".repeat(24_000);
	const { text } = await run(Buffer.from(output));
	expect(text).toContain("final detail");
});

it("keeps binary output from expanding past the text budget", async () => {
	const { text } = await run(Buffer.alloc(30_000, 0xff));
	expect(Buffer.byteLength(text)).toBeLessThan(33 * 1024);
});
