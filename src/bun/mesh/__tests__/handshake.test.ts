import { randomBytes } from "node:crypto";
import { authKey, discoveryTopic, Handshake, type HandshakeInput } from "../handshake";

const secret = randomBytes(32);
const [alice, bob] = [randomBytes(32), randomBytes(32)];

function sides(change: { alice?: Partial<HandshakeInput>; bob?: Partial<HandshakeInput> } = {}) {
	const handshakeHash = randomBytes(64);
	const key = authKey(secret);
	return {
		alice: new Handshake({ authKey: key, initiator: true, localKey: alice, remoteKey: bob, handshakeHash, ...change.alice }),
		bob: new Handshake({ authKey: key, initiator: false, localKey: bob, remoteKey: alice, handshakeHash, ...change.bob }),
	};
}

/** Runs it to the end; returns the initiator's proof. */
function run({ alice, bob }: ReturnType<typeof sides>): Buffer {
	const bobHello = bob.receive(alice.first() as Buffer).send as Buffer;
	const proof = alice.receive(bobHello).send as Buffer;
	const last = bob.receive(proof);
	expect(last.done).toBe(true);
	expect(alice.receive(last.send as Buffer).done).toBe(true);
	return proof;
}

describe("mesh handshake", () => {
	it("lets in two devices with the same secret, and nobody who only knows the topic", () => {
		run(sides());
		expect(() => run(sides({ alice: { authKey: authKey(randomBytes(32)) } }))).toThrow("Not a member");
		expect(() => run(sides({ alice: { authKey: discoveryTopic(secret) } }))).toThrow("Not a member");
	});

	it("sends a stranger nothing made from the secret before the stranger has proven itself", () => {
		const { bob } = sides();
		expect(bob.first()).toBeNull();
		const answer = bob.receive(Buffer.concat([Buffer.from([1]), randomBytes(32)])).send as Buffer;
		expect(answer.byteLength).toBe(33);
		expect(() => bob.receive(randomBytes(32))).toThrow("Not a member");
	});

	it("refuses a proof from an earlier connection, one passed on from another one, and its own sent back", () => {
		const old = run(sides());
		const next = sides();
		next.bob.receive(next.alice.first() as Buffer);
		expect(() => next.bob.receive(old)).toThrow("Not a member");

		// Somebody in the middle holds two connections and passes everything on: only Noise's hash differs.
		expect(() => run(sides({ bob: { handshakeHash: randomBytes(64) } }))).toThrow("Not a member");

		const mirror = sides();
		const mine = mirror.alice.receive(mirror.alice.first() as Buffer).send as Buffer;
		expect(() => mirror.alice.receive(mine)).toThrow("Not a member");
	});
});
