/**
 * The dev3 harness's Bedrock AWS profile sign-in: profile files read for names and regions only,
 * the runner's form tag and stored extras, and the file variable the worker must carry.
 * The same flow against the real runtime is `harness-contract.test.ts` ("bedrock-profile-sign-in").
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAwsProfiles } from "../../aws-profiles";
import { harnessWorkerEnv, piOnlyEnvKeys } from "../account-worker";
import { bashEnv } from "../turn";

const CONFIG = `
[default]
region = us-east-1

[profile og]
sso_session = corp
region = us-west-2

# a comment
[sso-session corp]
sso_region = us-east-1

[profile sandbox]
output = json
`;

const CREDENTIALS = `
[default]
aws_access_key_id = AKIAFAKE
aws_secret_access_key = fake-secret

[static-only]
aws_access_key_id = AKIAFAKE2
aws_secret_access_key = fake-secret-2
region = eu-central-1
`;

let tmp = "";
beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-aws-profiles-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("AWS profile files", () => {
	it("never returns a key or secret", () => {
		const home = join(tmp, "home");
		mkdirSync(join(home, ".aws"), { recursive: true });
		writeFileSync(join(home, ".aws", "config"), CONFIG);
		writeFileSync(join(home, ".aws", "credentials"), CREDENTIALS);
		const list = listAwsProfiles(null, home);
		expect(JSON.stringify(list)).not.toMatch(/AKIAFAKE|fake-secret/);
		expect(list).toEqual({
			profiles: [
				{ name: "default", region: "us-east-1" },
				{ name: "og", region: "us-west-2" },
				{ name: "sandbox" },
				{ name: "static-only", region: "eu-central-1" },
			],
			source: { kind: "default" },
		});
	});
});

describe("the agent's bash env", () => {
	it("drops the account's own AWS file unless the task env sets it", () => {
		const shell = { PATH: "/bin", AWS_CONFIG_FILE: "/bedrock/only", OTHER: "1" };
		expect(bashEnv(shell, { taskEnv: { DEV3_TASK_ID: "t" }, taskEnvUnset: ["AWS_CONFIG_FILE"] })).toEqual({ PATH: "/bin", OTHER: "1", DEV3_TASK_ID: "t" });
		// The user's own shell had one: harnessToolEnv hands it back through taskEnv, and it wins.
		expect(bashEnv(shell, { taskEnv: { AWS_CONFIG_FILE: "/home/.aws/mine" }, taskEnvUnset: ["AWS_CONFIG_FILE"] }).AWS_CONFIG_FILE).toBe("/home/.aws/mine");
		expect(bashEnv(shell, { taskEnv: {} }).AWS_CONFIG_FILE).toBe("/bedrock/only");
	});
});

describe("the Bedrock transport", () => {
	it("keeps the switch and the account's AWS files out of the agent's shell", () => {
		expect(piOnlyEnvKeys({ AWS_CONFIG_FILE: "/f", OPENAI_BASE_URL: "http://proxy" })).toEqual(["AWS_CONFIG_FILE", "AWS_BEDROCK_FORCE_HTTP1"]);
		const worker = harnessWorkerEnv({ PATH: "/bin" }, { AWS_CONFIG_FILE: "/f" }, "/a");
		const shell = bashEnv(worker, { taskEnv: {}, taskEnvUnset: piOnlyEnvKeys({ AWS_CONFIG_FILE: "/f" }) });
		expect(shell).not.toHaveProperty("AWS_BEDROCK_FORCE_HTTP1");
		expect(shell).not.toHaveProperty("AWS_CONFIG_FILE");
	});
});
