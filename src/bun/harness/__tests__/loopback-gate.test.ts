import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openLoopbackGate } from "./fixtures/loopback-gate";

const WAYS = ["fetch", "bun-fetch", "https", "websocket", "net", "tls", "http2", "bun-connect", "curl"];

it("refuses and names every way to another machine, in a process and in its worker, and lets a local server through", async () => {
	const server = createServer((_, response) => response.end("here"));
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const gate = await openLoopbackGate();
	const probe = spawn("bun", [join(__dirname, "fixtures/loopback-probe.ts"), `http://127.0.0.1:${(server.address() as AddressInfo).port}/`], { env: { ...process.env, ...gate.env }, stdio: ["ignore", "pipe", "inherit"] });
	let said = "";
	probe.stdout.on("data", (chunk) => (said += chunk));
	await new Promise((done) => probe.on("close", done));
	server.close();
	gate.close();
	expect(JSON.parse(said)).toEqual({ passed: [], local: ["here", "here"] });
	const asked = [...gate.tried].map((address) => address.split(":")[0]).sort();
	expect(asked).toEqual(WAYS.flatMap((way) => [`${way}.main.invalid`, `${way}.worker.invalid`]).sort());
}, 60_000);
