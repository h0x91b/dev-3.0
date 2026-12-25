/**
 * The device registry. A stored subscription is a standing capability to make
 * someone's phone buzz, so the properties that matter are that a device cannot
 * be registered twice, that removal is real, and that malformed input is
 * refused rather than persisted.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addSubscription, loadSubscriptions, saveSubscriptions } from "../web-push-store";

const dir = mkdtempSync(join(tmpdir(), "dev3-push-store-"));
const file = join(dir, "subs.json");

const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: "BPublicKey", auth: "AuthSecret" } });

beforeEach(() => {
	rmSync(file, { force: true });
});

describe("loading", () => {
	it("refuses a non-https endpoint", () => {
		writeFileSync(file, JSON.stringify([{ endpoint: "http://evil/1", keys: { p256dh: "x", auth: "y" } }]));
		expect(loadSubscriptions(file)).toEqual([]);
	});
});

describe("registering a device", () => {
	it("stores it with a timestamp, replaces rather than duplicates on re-subscribe, and keeps distinct devices apart", () => {
		const subs = addSubscription(sub("https://a/1"), "iPhone", file, new Date("2026-08-26T10:00:00Z"));
		expect(subs).toHaveLength(1);
		expect(subs[0].label).toBe("iPhone");
		expect(subs[0].createdAt).toBe("2026-08-26T10:00:00.000Z");
		const resubscribed = addSubscription(sub("https://a/1"), "iPhone renamed", file);
		expect(resubscribed).toHaveLength(1);
		expect(resubscribed[0].label).toBe("iPhone renamed");
		expect(addSubscription(sub("https://b/2"), "Mac", file)).toHaveLength(2);
	});
});

describe("at rest", () => {
	it("is written 0600 — it is a capability, not a preference", () => {
		saveSubscriptions([{ ...sub("https://a/1"), createdAt: new Date(0).toISOString() }], file);
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});
});
