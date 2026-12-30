import { readFileSync, rmSync } from "node:fs";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { sampledBash } from "../../bash-output";

it("keeps a failed command's tail and saves the full log when it crosses 32 KiB", async () => {
	const output = "first line\n" + "🙂".repeat(8_000) + "middle" + "🙂".repeat(9_000) + "failure";
	const bash = createBashTool(process.cwd(), { operations: { exec: async (_command, _cwd, { onData }) => {
		onData(Buffer.from(output));
		return { exitCode: 1 };
	} } });
	const result = await sampledBash(bash).execute("test", { command: "example" });
	const path = result.details?.fullOutputPath;
	try {
		expect(result.isError).toBe(true);
		const text = result.content.map((block) => block.type === "text" ? block.text : "").join("");
		expect(text).toMatch(/first line.*middle.*failure.*exit.*1/s);
		expect(text).not.toContain("�");
		expect(result.details?.truncation?.outputBytes).toBeLessThanOrEqual(32 * 1024);
		expect(text).toContain(path!);
		expect(readFileSync(path!, "utf8")).toBe(output);
	} finally {
		if (path) rmSync(path, { force: true });
	}
});
