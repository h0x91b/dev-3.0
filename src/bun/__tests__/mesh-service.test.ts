import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requireTestSandbox } from "../../../test-isolation";
import { MESH_DIR } from "../mesh/mesh-store";
import type { MeshTransport } from "../mesh/transport";
import { MeshService, meshService } from "../mesh-service";
import { meshCommandHandlers } from "../cli-socket/mesh-commands";

vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

const STATE = join(MESH_DIR, "mesh.json");
const started = vi.fn();
const stopped = vi.fn(async () => {});
const network = (): MeshTransport => ({ start: started, send: () => true, consumed() {}, close() {}, member() {}, refresh() {}, rawOpen() {}, rawReceived() {}, rawConsumed() {}, rawClose() {}, publish() {}, lookup() {}, stop: stopped });

let service: MeshService;

beforeEach(() => {
	requireTestSandbox();
	rmSync(MESH_DIR, { recursive: true, force: true });
	started.mockClear();
	stopped.mockClear();
	service = new MeshService(network, 20);
});

afterEach(() => service.stop());

it("starts nothing and writes nothing while the beta is locked", async () => {
	await service.startIfWanted();
	await expect(service.createGroup()).rejects.toThrow("closed beta");
	expect(await service.view()).toBeNull();
	expect(started).not.toHaveBeenCalled();
	expect(existsSync(STATE)).toBe(false);
});

it("stops when another dev3 of this computer switches the mesh off, and stays off after a restart", async () => {
	await service.unlock();
	await service.createGroup();
	expect(started).toHaveBeenCalledTimes(1);

	writeFileSync(STATE, JSON.stringify({ ...JSON.parse(readFileSync(STATE, "utf8")), enabled: false }));
	await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
	await new MeshService(network).startIfWanted();
	expect(started).toHaveBeenCalledTimes(1);
});

it("keeps the group secret out of the view, private on disk, and deletes it on leaving", async () => {
	await service.unlock();
	await service.createGroup();
	const { groupSecret, deviceSeed } = JSON.parse(readFileSync(STATE, "utf8"));
	const shown = await service.showSecret();
	const view = JSON.stringify(await service.view());
	for (const secret of [groupSecret, deviceSeed, shown]) expect(view).not.toContain(secret);
	if (process.platform !== "win32") expect(statSync(STATE).mode & 0o777).toBe(0o600);

	await service.leaveGroup();
	expect(readFileSync(STATE, "utf8")).not.toContain(groupSecret);
	expect(stopped).toHaveBeenCalled();
});

it("refuses the user's actions to an agent", async () => {
	const act = vi.spyOn(meshService, "act").mockResolvedValue("secret");
	const call = (params: Record<string, unknown>) => meshCommandHandlers["mesh.act"]({ action: "secret", ...params }, {});
	await expect(call({ sourceTaskId: "abc", terminal: true })).rejects.toThrow("mesh-user-only");
	await expect(call({})).rejects.toThrow("mesh-user-only");
	expect(act).not.toHaveBeenCalled();
	await expect(call({ terminal: true })).resolves.toEqual({ result: "secret" });
});
