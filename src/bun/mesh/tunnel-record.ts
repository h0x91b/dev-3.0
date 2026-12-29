/**
 * Where a device's Cloudflare tunnel can be reached, as a record in the public DHT. Its key comes from the group secret
 * and the device id, and its content is encrypted for the group, so a stranger can neither find nor read it.
 * A member could forge one, and would gain nothing: Noise and the group handshake still prove who answers there.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { devicePublicKey } from "./device-key";
import { derive } from "./handshake";

const IV_BYTES = 12;
const TAG_BYTES = 16;

export class TunnelRecords {
	private readonly valueKey: Buffer;

	constructor(private readonly groupSecret: Uint8Array) {
		this.valueKey = derive(groupSecret, "dev3-tunnel-value-v1");
	}

	/** The seed that signs the record of this device in the DHT. */
	seed(deviceId: string): Buffer {
		return derive(this.groupSecret, `dev3-tunnel-record-v1:${deviceId}`);
	}

	/** Where the DHT keeps the record of this device, hex. */
	key(deviceId: string): string {
		return devicePublicKey(this.seed(deviceId)).toString("hex");
	}

	/** Null means: no tunnel any more. */
	seal(deviceId: string, url: string | null): Buffer {
		const iv = randomBytes(IV_BYTES);
		const cipher = createCipheriv("aes-256-gcm", this.valueKey, iv).setAAD(Buffer.from(deviceId));
		return Buffer.concat([iv, cipher.update(JSON.stringify({ url })), cipher.final(), cipher.getAuthTag()]);
	}

	/** Null for a withdrawn tunnel and for anything this group did not write. */
	open(deviceId: string, sealed: Uint8Array): string | null {
		try {
			const bytes = Buffer.from(sealed);
			const decipher = createDecipheriv("aes-256-gcm", this.valueKey, bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
			decipher.setAAD(Buffer.from(deviceId)).setAuthTag(bytes.subarray(-TAG_BYTES));
			const { url } = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(IV_BYTES, -TAG_BYTES)), decipher.final()]).toString());
			return typeof url === "string" ? url : null;
		} catch {
			return null;
		}
	}
}
