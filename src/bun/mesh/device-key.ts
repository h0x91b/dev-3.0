/** The device's Ed25519 key, from its seed exactly as Hyperswarm makes it from the same seed. */
import { createPrivateKey, createPublicKey } from "node:crypto";

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

export function devicePublicKey(seed: Uint8Array): Buffer {
	const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
	return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);
}
