/** The group secret as a person copies it: always 256 random bits, never a password somebody made up. */
import { createHash, randomBytes } from "node:crypto";

const PREFIX = "dev3mesh1-";
const CHECK_BYTES = 4;

export const newGroupSecret = (): Buffer => randomBytes(32);

export function formatGroupSecret(secret: Uint8Array): string {
	return PREFIX + Buffer.concat([secret, check(secret)]).toString("base64url");
}

/** Null for anything that is not a whole, unchanged secret. The text itself never goes into an error. */
export function parseGroupSecret(text: string): Buffer | null {
	const compact = text.replace(/\s+/g, "");
	if (!compact.startsWith(PREFIX)) return null;
	const bytes = Buffer.from(compact.slice(PREFIX.length), "base64url");
	const secret = bytes.subarray(0, 32);
	if (bytes.byteLength !== 32 + CHECK_BYTES || !check(secret).equals(bytes.subarray(32))) return null;
	return formatGroupSecret(secret) === compact ? Buffer.from(secret) : null;
}

/** Catches a character lost while copying; it protects nothing. */
function check(secret: Uint8Array): Buffer {
	return createHash("sha256").update("dev3-mesh-secret-check").update(secret).digest().subarray(0, CHECK_BYTES);
}
