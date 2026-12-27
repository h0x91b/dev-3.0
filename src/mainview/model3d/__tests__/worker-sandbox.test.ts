import { expect, it, vi } from "vitest";
import { closeNetwork, ModelFileSpace } from "../worker-sandbox";

it("gives a model its own files and names the rest without asking for them", () => {
	const space = new ModelFileSpace([{ name: "textures/wood.png", bytes: new ArrayBuffer(4) }], () => {});
	expect(space.resolve("C:\\art\\Wood.png")).toMatch(/^blob:/);
	for (const url of ["https://evil.example/a.png", "//evil.example/b.png", "file:///etc/passwd", "../../secret.png"]) expect(space.resolve(url)).toBe("dev3-absent:file");
	expect([...space.external]).toEqual(["https://evil.example/a.png", "//evil.example/b.png"]);
	expect([...space.missing]).toEqual(["passwd", "secret.png"]);
});

it("leaves the parser no way to the network", async () => {
	const fetched = vi.fn(async () => new Response("ok"));
	const scope = { fetch: fetched as unknown as typeof fetch, XMLHttpRequest: class {}, WebSocket: class {}, importScripts: () => {} };
	closeNetwork(scope);
	await scope.fetch("blob:x");
	await expect(scope.fetch("https://evil.example/")).rejects.toThrow("outside itself");
	await expect(scope.fetch(new Request("http://127.0.0.1/"))).rejects.toThrow("outside itself");
	expect(fetched).toHaveBeenCalledTimes(1);
	expect([scope.XMLHttpRequest, scope.WebSocket, scope.importScripts]).toEqual([undefined, undefined, undefined]);
});
