/** Tries every way out of this machine, in this process and in a worker, and answers how each ended. `argv[2]`: a server that is here. */
import { spawnSync } from "node:child_process";
import { connect as connectHttp2 } from "node:http2";
import { request } from "node:https";
import { connect } from "node:net";
import { connect as connectTls } from "node:tls";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const place = isMainThread ? "main" : "worker";
const here = isMainThread ? process.argv[2] : (workerData as string);
const failed = (emitter: { on(event: "error", listener: (error: Error) => void): unknown }) => new Promise((_, reject) => emitter.on("error", reject));
const WAYS: Record<string, (host: string) => unknown> = {
	fetch: async (host) => { if ((await fetch(`https://${host}/`)).status === 403) throw new Error("refused"); },
	"bun-fetch": async (host) => { if ((await Bun.fetch(`https://${host}/`)).status === 403) throw new Error("refused"); },
	https: (host) => new Promise((_, reject) => request(`https://${host}/`).on("error", reject).on("close", () => reject(new Error("closed"))).end()),
	websocket: (host) => new WebSocket(`wss://${host}/`),
	net: (host) => failed(connect(443, host)),
	tls: (host) => failed(connectTls(443, host)),
	http2: (host) => failed(connectHttp2(`https://${host}`)),
	"bun-connect": (host) => Bun.connect({ hostname: host, port: 443, socket: { data() {} } }),
	curl: (host) => { if (spawnSync("curl", ["-sS", "--max-time", "5", `https://${host}/`]).status !== 0) throw new Error("refused"); },
};
const passed: string[] = [];
for (const [way, go] of Object.entries(WAYS)) {
	try {
		await go(`${way}.${place}.invalid`);
		passed.push(`${way} in ${place}`);
	} catch {}
}
const local = await (await fetch(here)).text();
if (isMainThread) {
	const worker = new Worker(new URL("./loopback-probe-worker.ts", import.meta.url).pathname, { workerData: here });
	const inside = await new Promise<{ passed: string[]; local: string }>((done) => worker.once("message", done));
	await worker.terminate();
	console.log(JSON.stringify({ passed: [...passed, ...inside.passed], local: [local, inside.local] }));
	process.exit(0);
}
parentPort?.postMessage({ passed, local });
