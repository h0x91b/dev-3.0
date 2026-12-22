import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { devConversation, devHistoryPage, parseDevConversation } from "../conversation";
import { EXTENSION_DEV_ANSWERS, isExtensionDevRpc } from "../rpc-policy";

describe("what a dev page may ask for", () => {
	it("never both runs and fakes a method", () => {
		for (const method of Object.keys(EXTENSION_DEV_ANSWERS)) expect(isExtensionDevRpc(method), method).toBe(false);
	});

	it.each(["installExtension", "spawnVariants", "deleteTask", "sendHarnessMessage", "listAgentAccounts", "getGitHubPullRequests", "openQuickShell", "saveGlobalSettings", "toString"])("refuses %s", (method) => {
		expect(isExtensionDevRpc(method)).toBe(false);
	});
});

describe("the sample conversation", () => {
	it("has a failed, a finished and an unfinished tool call, an edit with a patch, and fenced blocks", async () => {
		const { messages, runningRunId, composer } = await devConversation(null);
		const blocks = messages.flatMap((message) => (message.role === "assistant" ? message.blocks : []));
		const tools = blocks.filter((block) => block.kind === "tool");
		expect(tools.map((tool) => tool.result?.isError)).toEqual([true, false, false, false, undefined]);
		expect(tools.some((tool) => tool.result?.patch)).toBe(true);
		expect(blocks.some((block) => block.kind === "text" && block.text.includes("```csv"))).toBe(true);
		expect({ runningRunId, choice: composer.choice }).toEqual({ runningRunId: null, choice: null });
	});

	it("takes the author's own messages, ids optional, and names the broken one", async () => {
		const dir = `${process.env.DEV3_TEST_ROOT}/dev-conversation`;
		mkdirSync(dir, { recursive: true });
		writeFileSync(`${dir}/c.json`, JSON.stringify([{ role: "assistant", blocks: [{ kind: "tool", name: "my_tool", args: { x: 1 }, result: { text: "hi" } }] }]));
		expect((await devConversation(`${dir}/c.json`)).messages).toEqual([{ id: "message-1", at: expect.any(String), role: "assistant", blocks: [{ kind: "tool", id: "message 1, block 1", name: "my_tool", args: { x: 1 }, result: { text: "hi", isError: false } }] }]);
		writeFileSync(`${dir}/c.json`, "[");
		await expect(devConversation(`${dir}/c.json`)).rejects.toThrow(/could not be read as JSON/);
		expect(() => parseDevConversation([{ role: "user", text: "a" }, { role: "assistant" }])).toThrow(/message 2/);
	});

	it("hands out a long conversation in pages, in both directions and around one message", async () => {
		const dir = `${process.env.DEV3_TEST_ROOT}/dev-history`;
		mkdirSync(dir, { recursive: true });
		writeFileSync(`${dir}/c.json`, JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, role: "user", text: "x" }))));
		const page = async (anchor: Parameters<typeof devHistoryPage>[1]["anchor"], limit: number) => {
			const got = await devHistoryPage(`${dir}/c.json`, { anchor, limit });
			return got.status === "gone" ? "gone" : [got.messages.map((message) => message.id).join(), got.hasOlder, got.hasNewer];
		};
		expect(await page({ before: "m4" }, 3)).toEqual(["m1,m2,m3", true, true]);
		expect(await page({ before: "m2" }, 3)).toEqual(["m0,m1", false, true]);
		expect(await page({ after: "m6" }, 3)).toEqual(["m7,m8", true, false]);
		expect(await page({ around: "m4" }, 3)).toEqual(["m3,m4,m5", true, true]);
		expect(await page({ before: "nobody" }, 3)).toBe("gone");
	});
});
