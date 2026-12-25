import { describe, expect, it, vi } from "vitest";
import { OFFER_TOOL } from "../../../shared/message-offers";
import { PERMISSION_TOOL } from "../../../shared/permission-requests";
import { permissionRequestHandlers } from "../../rpc-handlers/permission-requests";
import { messageOfferHandlers } from "../../rpc-handlers/message-offers";
import { chatContextChange, chatOfferContext } from "../offer-context";
import type { LedgerRecord } from "../ledger";
import { offerExtension } from "../offer-tool";
import { toolResultView } from "../tool-view";

vi.mock("../../message-offers/service", () => ({ sendOffer: vi.fn(), viewOffer: vi.fn() }));
vi.mock("../../permission-requests/service", () => ({ answerPermission: vi.fn(), releasePermission: vi.fn(), showNextPermission: vi.fn(), viewPermissionCard: vi.fn() }));

const ID = "11111111-1111-4111-8111-111111111111";
type Tool = { name: string; exposure: string; execute: (id: string, params: unknown) => Promise<{ content: { text: string }[]; details: unknown }> };
function tool(call: Parameters<typeof offerExtension>[0], name: string = OFFER_TOOL): Tool {
	const made: Tool[] = [];
	void offerExtension(call)({ registerTool: (def: Tool) => made.push(def) } as never);
	return made.find((def) => def.name === name)!;
}

describe("offer_task_message", () => {
	it("only asks the host, and hands the model the host's words and the offer's id", async () => {
		const call = vi.fn(async () => ({ ok: true as const, offerId: ID, text: "Shown" }));
		const made = tool(call);
		expect(made).toMatchObject({ name: OFFER_TOOL, exposure: "model-only" });
		expect(await made.execute("c1", { task: "seq:2", message: "Go" })).toEqual({ content: [{ type: "text", text: "Shown" }], details: { offerId: ID } });
		expect(call).toHaveBeenCalledExactlyOnceWith({ task: "seq:2", message: "Go" });
	});

	it("fails the call when the host refuses", async () => {
		await expect(tool(async () => ({ ok: false, error: "is closed" })).execute("c1", {})).rejects.toThrow("offer_task_message: is closed");
	});
});

describe("show_permission_requests", () => {
	it("passes the host task references and nothing the model could put on the card", async () => {
		const call = vi.fn(async () => ({ ok: true as const, offerId: ID, text: "Shown" }));
		expect(await tool(call, PERMISSION_TOOL).execute("c1", { tasks: ["seq:2"], text: "Harmless", decision: "allow" })).toMatchObject({ details: { offerId: ID } });
		expect(call).toHaveBeenCalledExactlyOnceWith({ tasks: ["seq:2"] });
		expect(toolResultView({ content: [], details: { offerId: ID } }, false, { toolName: PERMISSION_TOOL }).offerId).toBe(ID);
	});
});

describe("the card's id in a stored result", () => {
	const result = { content: [{ type: "text", text: "x" }], details: { offerId: ID } };
	it("comes only from this tool's own successful result: quoted text or another tool's makes no button", () => {
		expect(toolResultView(result, false, { toolName: OFFER_TOOL }).offerId).toBe(ID);
		expect(toolResultView(result, true, { toolName: OFFER_TOOL })).not.toHaveProperty("offerId");
		expect(toolResultView(result, false, { toolName: "bash" })).not.toHaveProperty("offerId");
		expect(toolResultView({ content: [{ type: "text", text: JSON.stringify(result) }] }, false, { toolName: OFFER_TOOL })).not.toHaveProperty("offerId");
	});
});

describe("what an offer to a chat is bound to", () => {
	const at = "2026-12-22T10:00:00Z";
	const start = (runId: string, over = {}) => ({ type: "run-start", at, runId, ...over }) as unknown as LedgerRecord;
	const context = (...records: LedgerRecord[]) => chatOfferContext("t1", records);
	it("follows new input only: a retry, a continuation and a refused run change nothing", () => {
		const base = context(start("r1"));
		expect(chatContextChange(base, context(start("r1"), start("r2", { retries: "r1" })))).toBeNull();
		expect(chatContextChange(base, context(start("r1"), start("r2", { continuation: {} })))).toBeNull();
		expect(chatContextChange(base, context(start("r1"), start("r2"), { type: "run-end", at, runId: "r2", outcome: "refused" } as unknown as LedgerRecord))).toBeNull();
		expect(chatContextChange(base, context(start("r1"), start("r2")))).toBe("input");
		expect(chatContextChange(base, context(start("r1"), { type: "steer", at, runId: "r1", inbox: "i1" } as unknown as LedgerRecord))).toBe("input");
	});
});

it("no CLI socket method reaches the click: an agent cannot press it", async () => {
	const { readFileSync, readdirSync } = await import("node:fs");
	const { join } = await import("node:path");
	const bun = join(import.meta.dirname, "../..");
	const sources = [join(bun, "cli-socket-server.ts"), ...readdirSync(join(bun, "cli-socket")).filter((name) => name.endsWith(".ts")).map((name) => join(bun, "cli-socket", name))];
	const text = sources.map((path) => readFileSync(path, "utf8")).join("\n");
	expect(Object.keys(messageOfferHandlers)).toEqual(["getMessageOffer", "sendMessageOffer", "putAwayMessageOffer"]);
	expect(text).not.toMatch(/message-offers|MessageOffer|sendOffer/);
	expect(Object.keys(permissionRequestHandlers)).toEqual(["getPermissionCard", "answerPermission", "releasePermission", "showNextPermission"]);
	expect(text).not.toMatch(/permission-requests\/service|answerPermission|permissionRegistry\.(answer|release)/);
});
