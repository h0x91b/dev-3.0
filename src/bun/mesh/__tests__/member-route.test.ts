import { randomBytes } from "node:crypto";
import { MemoryNetwork } from "./memory-network";
import { MemberRoute } from "../member-route";
import { RawStreams } from "../raw-streams";

const [ME, A, B, STRANGE] = ["0", "a", "b", "c"].map((digit) => digit.repeat(64));
const channel = randomBytes(16);
const frame = (kind: number, body: Uint8Array = Buffer.alloc(0)) => Buffer.concat([Buffer.from([1, kind]), channel, body]);
const ask = frame(1, Buffer.from(B, "hex"));

function middle(allowed: boolean, reached = [A, B, STRANGE]) {
	const sent: [string, number][] = [];
	const host = { deviceId: ME, send: (to: string, bytes: Uint8Array) => sent.push([to, bytes[1]]) > 0, reaches: (id: string) => reached.includes(id), forwarders: () => [] };
	return { sent, route: new MemberRoute(host, new RawStreams(new MemoryNetwork().join(randomBytes(32))), allowed) };
}

it("passes nothing on unless the person offered it, and stops at once when they take it back", () => {
	const refusing = middle(false);
	refusing.route.receive(A, ask);
	expect(refusing.sent).toEqual([[A, 5]]);

	const offering = middle(true);
	offering.route.receive(A, ask);
	offering.route.receive(A, frame(3, Buffer.from("x")));
	expect(offering.sent).toEqual([[B, 2], [B, 3]]);
	offering.route.allow(false);
	offering.route.receive(A, frame(3, Buffer.from("x")));
	expect(offering.sent.slice(2)).toEqual([[A, 5], [B, 5]]);
});

it("lets only the two ends use their connection", () => {
	const { route, sent } = middle(true);
	route.receive(A, ask);
	route.receive(STRANGE, frame(3, Buffer.from("injected")));
	route.receive(STRANGE, frame(5));
	expect(sent).toEqual([[B, 2]]);
	route.receive(B, frame(3, Buffer.from("answer")));
	expect(sent[1]).toEqual([A, 3]);
});

it("cuts off an end that sends more than the other one took, and never loses a close in a full queue", () => {
	const { route, sent } = middle(true);
	route.receive(A, ask);
	for (let i = 0; i < 4; i++) route.receive(A, frame(3, Buffer.alloc(32 * 1024)));
	expect(sent.slice(-2)).toEqual([[A, 5], [B, 5]]);

	let full = true;
	const later: number[] = [];
	const host = { deviceId: ME, send: (_to: string, bytes: Uint8Array) => !full && later.push(bytes[1]) > 0, reaches: () => true, forwarders: () => [] };
	const busy = new MemberRoute(host, new RawStreams(new MemoryNetwork().join(randomBytes(32))), true);
	busy.receive(A, ask);
	busy.receive(A, frame(5));
	full = false;
	busy.tick([]);
	expect(later).toEqual([2, 5]);
});
