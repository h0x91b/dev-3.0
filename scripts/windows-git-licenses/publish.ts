/** Both channels share one object outside version retention. Publish it before any binaries. */
import { statSync } from "node:fs";
import { join } from "node:path";
import { FEED_ROOT } from "../release-bucket";
import { LIMIT_FLOOR_MS, runRepeatedly } from "../limited-command";
import { buildSourceBundle } from "./bundle";
import { SOURCE_DIR, sourceBundleName } from "./lib";

const [bucket, ...prefix] = FEED_ROOT.slice("s3://".length).split("/");

export async function ensureGitSources(work: string): Promise<void> {
	const name = sourceBundleName();
	const key = [...prefix, SOURCE_DIR, name].join("/");
	const object = ["--bucket", bucket, "--key", key];
	const head = await runRepeatedly("checking Git sources", "aws", ["s3api", "head-object", ...object], { limitMs: LIMIT_FLOOR_MS });
	if (head.code === 0 && JSON.parse(head.stdout).ContentLength > 0) return;
	if (!/\b404\b|Not Found/.test(head.stderr)) throw new Error(`Cannot verify ${name}: ${head.stderr}`);
	const file = await buildSourceBundle(work, join(work, "cache"));
	// Stable and Canary can race on a fresh pin. Only one may create the object, never overwrite it.
	const put = await runRepeatedly("publishing Git sources", "aws", ["s3api", "put-object", ...object, "--body", file, "--if-none-match", "*"], { bytes: statSync(file).size });
	if (put.code !== 0 && !/PreconditionFailed/.test(put.stderr)) throw new Error(`Cannot publish ${name}: ${put.stderr}`);
	if (put.code !== 0) {
		const winner = await runRepeatedly("verifying concurrent Git sources", "aws", ["s3api", "head-object", ...object], { limitMs: LIMIT_FLOOR_MS });
		if (winner.code !== 0 || !(JSON.parse(winner.stdout).ContentLength > 0)) throw new Error(`Cannot confirm ${name}`);
	}
}
