/**
 * A mock of the Images service on 127.0.0.1, in the shape the Codex source gives it. It is not OpenAI's service and proves
 * nothing about it. Every request is kept and counted. On a raw socket: Bun's `node:http` never reports a client that hung up.
 */
import { type AddressInfo, createServer, type Socket } from "node:net";
import { picturePng } from "./png";

export interface ImagesCall {
	path: string;
	headers: Record<string, string>;
	body: { prompt: string; background: string; model: string; quality: string; size: string; images?: { image_url: string }[] };
	/** The client hung up before an answer. */
	aborted: boolean;
}

/** `null` drops the connection without an answer; `cut` drops it after the headers and half the body. */
export type ImagesReply = { status: number; headers?: Record<string, string>; body: string; cut?: true } | null;

export const LIMIT_RESETS_AT = 1_800_000_000;
/** In every image's metadata: it may reach the sidecar file and nothing else. */
export const METADATA_MARK = "synthetic-metadata-mark";

/** Listens on loopback and answers each request once with what `respond` says. */
export function startImagesReceiver(respond: (call: ImagesCall, count: number) => ImagesReply | Promise<ImagesReply>) {
	const calls: ImagesCall[] = [];
	const open = new Set<Socket>();
	/** Answered, or dropped by this mock on purpose: the close that follows is not the client's. */
	const answered = new Set<ImagesCall>();
	const answer = async (socket: Socket, call: ImagesCall) => {
		const reply = await respond(call, calls.length);
		if (socket.destroyed || call.aborted) return;
		answered.add(call);
		if (!reply) return void socket.destroy();
		const text = [`HTTP/1.1 ${reply.status} Synthetic`, "content-type: application/json", `content-length: ${Buffer.byteLength(reply.body)}`, "connection: close", ...Object.entries(reply.headers ?? {}).map(([name, header]) => `${name}: ${header}`), "", reply.body].join("\r\n");
		if (reply.cut) socket.write(text.slice(0, -Math.ceil(reply.body.length / 2)), () => setTimeout(() => socket.destroy(), 300));
		else socket.end(text);
	};
	const server = createServer((socket) => {
		open.add(socket);
		let received = Buffer.alloc(0);
		let call: ImagesCall | undefined;
		const gone = () => {
			open.delete(socket);
			if (call && !answered.has(call)) call.aborted = true;
		};
		socket.on("error", gone);
		socket.on("end", gone);
		socket.on("close", gone);
		socket.on("data", (chunk) => {
			received = Buffer.concat([received, chunk as Buffer]);
			const head = received.indexOf("\r\n\r\n");
			if (call || head < 0) return;
			const [first, ...lines] = received.subarray(0, head).toString("latin1").split("\r\n");
			const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
			const body = received.subarray(head + 4);
			if (body.length < Number(headers["content-length"])) return;
			call = { path: first.split(" ")[1], headers, body: JSON.parse(body.toString("utf8")) as ImagesCall["body"], aborted: false };
			calls.push(call);
			void answer(socket, call);
		});
	});
	return new Promise<{ baseUrl: string; calls: ImagesCall[]; stop: () => void }>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve({
			baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mock`,
			calls,
			stop: () => {
				for (const socket of open) socket.destroy();
				server.close();
			},
		}));
	});
}

export function startFakeImages(expected: { bearer: string; accountId: string }) {
	return startImagesReceiver(async ({ headers, body: { prompt, background, images } }, count) => {
		const reply = (status: number, value: unknown, extra: Record<string, string> = {}): ImagesReply => ({ status, headers: extra, body: value === null ? "" : JSON.stringify(value) });
		const error = (status: number, type: string, message: string, extra: object = {}, more?: Record<string, string>) => reply(status, { error: { type, message, ...extra } }, more);
		if (headers.authorization !== `Bearer ${expected.bearer}` || headers["chatgpt-account-id"] !== expected.accountId) return error(401, "invalid_token", "bad sign-in");
		if (prompt.includes("[limit]")) return error(429, "usage_limit_reached", "image limit reached", { resets_at: LIMIT_RESETS_AT, plan_type: "plus" }, { "x-codex-active-limit": "image_gen", "x-image-gen-primary-used-percent": "100" });
		if (prompt.includes("[500]")) return error(500, "server_error", "synthetic outage");
		if (prompt.includes("[reject]")) return error(400, "invalid_request_error", `refused by policy; echo ${expected.bearer} of ${expected.accountId}`);
		if (prompt.includes("[empty]")) return reply(200, { created: 1, data: [] });
		if (prompt.includes("[text]")) return reply(200, { created: 1, data: [{ b64_json: Buffer.from("not an image").toString("base64") }] });
		if (prompt.includes("[redirect]")) return reply(307, null, { location: "/elsewhere" });
		if (prompt.includes("[drop]")) return null;
		if (prompt.includes("[cut]")) return { status: 200, headers: { "x-codex-imagegen-request-id": "req_synthetic_cut" }, body: JSON.stringify({ created: 1, data: [{ b64_json: "x".repeat(4_000) }] }), cut: true };
		if (prompt.includes("[slow]")) await new Promise((done) => setTimeout(done, 4_000));
		return reply(200, { created: 1, background, size: "1024x640", data: [{ b64_json: picturePng(1024, 640, images ? "edit" : "new").toString("base64"), generation_id: `gen_${count}`, image_metadata: { note: METADATA_MARK } }] }, { "x-codex-imagegen-request-id": `req_synthetic_${count}` });
	});
}
