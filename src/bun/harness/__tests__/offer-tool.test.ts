import { describe, expect, it, vi } from "vitest";
import { OFFER_TOOL } from "../../../shared/message-offers";
import { PERMISSION_TOOL } from "../../../shared/permission-requests";
import { permissionRequestHandlers } from "../../rpc-handlers/permission-requests";
import { messageOfferHandlers } from "../../rpc-handlers/message-offers";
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

it("no CLI socket method reaches the click: an agent cannot press it", async () => {
	const { readFileSync, readdirSync } = await import("node:fs");
	const { join } = await import("node:path");
	const bun = join(import.meta.dirname, "../..");
	const sources = [join(bun, "cli-socket-server.ts"), ...readdirSync(join(bun, "cli-socket")).filter((name) => name.endsWith(".ts")).map((name) => join(bun, "cli-socket", name))];
	const text = sources.map((path) => readFileSync(path, "utf8")).join("\n");
	expect(Object.keys(messageOfferHandlers)).toEqual(["getMessageOffer", "sendMessageOffer", "cancelMessageOffer", "putAwayMessageOffer"]);
	expect(text).not.toMatch(/message-offers|MessageOffer|sendOffer/);
	expect(Object.keys(permissionRequestHandlers)).toEqual(["getPermissionCard", "answerPermission", "releasePermission", "showNextPermission"]);
	expect(text).not.toMatch(/permission-requests\/service|answerPermission|permissionRegistry\.(answer|release)/);
});
