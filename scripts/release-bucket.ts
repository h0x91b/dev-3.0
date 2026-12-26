/** The release bucket, reached through the aws CLI with the publishing credentials. */

import { spawnSync } from "node:child_process";
import type { FeedProbe } from "../src/shared/canary-publish";

export const FEED_ROOT = "s3://h0x91b-releases/dev-3.0";

const READ_LIMIT_MS = 60_000;
const READ_ATTEMPTS = 3;

/** One authenticated read, repeated when it hangs. Absent is claimed only on an explicit 404 / NoSuchKey. */
export function readFeedObject(key: string): FeedProbe {
	const attempt = () => spawnSync("aws", ["s3", "cp", `${FEED_ROOT}/${key}`, "-"], { encoding: "utf8", timeout: READ_LIMIT_MS, killSignal: "SIGKILL" });
	const hung = (r: ReturnType<typeof attempt>) => (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
	let result = attempt();
	for (let n = 1; hung(result) && n < READ_ATTEMPTS; n++) result = attempt();
	if (hung(result)) return { kind: "undecidable", detail: `no answer in ${READ_LIMIT_MS / 1000} s, ${READ_ATTEMPTS} times` };
	if (result.error) return { kind: "undecidable", detail: `the aws CLI could not be run: ${result.error.message}` };
	if (result.status === 0) return { kind: "present", body: result.stdout };
	const stderr = (result.stderr || "").trim();
	if (/\b404\b|NoSuchKey|Not Found|does not exist/i.test(stderr)) return { kind: "absent" };
	return { kind: "undecidable", detail: stderr || `aws exited ${result.status} without saying why` };
}
