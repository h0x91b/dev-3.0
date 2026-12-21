/**
 * The dev3 harness's Bedrock AWS profile sign-in: profile files read for names and regions only,
 * the runner's form tag and stored extras, and the file variable the worker must carry.
 * The same flow against the real runtime is `harness-contract.test.ts` ("bedrock-profile-sign-in").
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { awsFileStyle, bedrockProfileEnv, mergeAwsProfiles, parseAwsProfiles } from "../../../shared/aws-profiles";
import { listAwsProfiles } from "../../aws-profiles";
import { harnessWorkerEnv, type HarnessSignInHandlers, type HarnessSignInResult, piOnlyEnvKeys } from "../account-worker";
import { bedrockWorkerEnv, listHarnessAccounts } from "../accounts";
import { bashEnv } from "../turn";
import { HarnessSignIns, type SignInWorker } from "../sign-in";
import type { WorkerToHost } from "../protocol";
import { runSignIn, type SignInRuntime, type SignInRuntimePrompt, withBedrockProfileEnv } from "../sign-in-runner";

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
	it("reads profile names and regions only, skipping sso-session sections", () => {
		expect(parseAwsProfiles(CONFIG, "config")).toEqual([{ name: "default", region: "us-east-1" }, { name: "og", region: "us-west-2" }, { name: "sandbox" }]);
		expect(parseAwsProfiles(CREDENTIALS, "credentials")).toEqual([{ name: "default" }, { name: "static-only", region: "eu-central-1" }]);
	});

	it("merges files: the first names a profile, a later one fills a missing region; default sorts first", () => {
		expect(mergeAwsProfiles([{ name: "b" }, { name: "default" }], [{ name: "b", region: "us-west-2" }, { name: "a" }])).toEqual([
			{ name: "default" },
			{ name: "a" },
			{ name: "b", region: "us-west-2" },
		]);
	});

	it("tells a config file from a credentials file", () => {
		expect(awsFileStyle(CONFIG)).toBe("config");
		expect(awsFileStyle("[x]\naws_access_key_id = A\naws_secret_access_key = B\n")).toBe("credentials");
		// A credentials file may carry a region too; only config's own headers make it a config file.
		expect(awsFileStyle("[prod]\naws_access_key_id = A\naws_secret_access_key = B\nregion = eu-west-1\n")).toBe("credentials");
		expect(awsFileStyle("[profile prod]\naws_access_key_id = A\nregion = eu-west-1\n")).toBe("config");
	});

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

	it("lists nothing, without an error, when ~/.aws does not exist", () => {
		expect(listAwsProfiles(null, join(tmp, "nobody"))).toEqual({ profiles: [], source: { kind: "default" } });
	});

	it("reads a chosen file alone and names the variable that points the SDK at it", () => {
		const config = join(tmp, "custom-config");
		writeFileSync(config, CONFIG);
		expect(listAwsProfiles(config, join(tmp, "nobody")).source).toEqual({ kind: "file", path: config, envKey: "AWS_CONFIG_FILE" });
		const creds = join(tmp, "custom-creds");
		writeFileSync(creds, "[only]\naws_access_key_id = A\naws_secret_access_key = B\n");
		expect(listAwsProfiles(creds, join(tmp, "nobody"))).toEqual({
			profiles: [{ name: "only" }],
			source: { kind: "file", path: creds, envKey: "AWS_SHARED_CREDENTIALS_FILE" },
		});
	});

	it("reports a chosen file that is missing or relative", () => {
		expect(listAwsProfiles(join(tmp, "gone"), tmp).error).toMatch(/does not exist/);
		expect(listAwsProfiles("relative/config", tmp).error).toMatch(/full path/);
	});

	it("keeps only the variables a profile sign-in may store", () => {
		expect(bedrockProfileEnv({ AWS_REGION: " us-west-2 ", AWS_CONFIG_FILE: "/c", AWS_SECRET_ACCESS_KEY: "x", AWS_SHARED_CREDENTIALS_FILE: "" })).toEqual({
			AWS_REGION: "us-west-2",
			AWS_CONFIG_FILE: "/c",
		});
		expect(bedrockProfileEnv(null)).toEqual({});
	});
});

describe("the runner's Bedrock profile step", () => {
	/** A runtime whose login asks what pi-ai's Bedrock flow asks, and a credential store in memory. */
	function bedrockRuntime(store: Map<string, unknown>, extra: { providerId?: string } = {}): SignInRuntime {
		return {
			getProviders: () => [],
			logout: async () => {},
			login: async (providerId, _type, interaction) => {
				const method = await interaction.prompt({ type: "select", message: "Select Amazon Bedrock authentication method:", options: [{ id: "bearer-token", label: "Bearer token" }, { id: "aws-profile", label: "AWS profile" }] });
				const credential =
					method === "bearer-token"
						? { type: "api_key", key: await interaction.prompt({ type: "secret", message: "Enter Amazon Bedrock bearer token" }) }
						: { type: "api_key", env: { AWS_PROFILE: await interaction.prompt({ type: "text", message: "Enter AWS profile name" }) } };
				store.set(extra.providerId ?? providerId, credential);
				return credential;
			},
			credentials: {
				modify: async (providerId, fn) => {
					const next = fn(store.get(providerId));
					if (next !== undefined) store.set(providerId, next);
					return next;
				},
			},
		};
	}

	async function run(runtime: SignInRuntime, providerId: string, answers: { value: string; env?: Record<string, string> }[]) {
		const posts: WorkerToHost[] = [];
		const handle = runSignIn(runtime, { loginId: "L", providerId, method: "api_key", deviceId: "d" }, (m) => posts.push(m));
		const prompts: SignInRuntimePrompt[] = [];
		for (const answer of answers) {
			await vi.waitFor(() => expect(posts.filter((m) => m.type === "sign-in-prompt")).toHaveLength(prompts.length + 1));
			const shownPrompts = posts.filter((m) => m.type === "sign-in-prompt");
			const shown = shownPrompts[shownPrompts.length - 1] as Extract<WorkerToHost, { type: "sign-in-prompt" }>;
			prompts.push(shown.prompt as never);
			handle.answer(shown.prompt.id, answer.value, false, answer.env);
		}
		await handle.done;
		return { posts, prompts: prompts as unknown as { kind?: string; type: string }[] };
	}

	it("tags only the profile name prompt, and stores region and file beside the profile", async () => {
		const store = new Map<string, unknown>();
		const { prompts, posts } = await run(bedrockRuntime(store), "amazon-bedrock", [
			{ value: "aws-profile" },
			{ value: "og", env: { AWS_REGION: "us-west-2", AWS_CONFIG_FILE: "/c", AWS_ACCESS_KEY_ID: "nope" } },
		]);
		expect(prompts.map((p) => p.kind ?? null)).toEqual([null, "aws-profile"]);
		expect(store.get("amazon-bedrock")).toEqual({ type: "api_key", env: { AWS_PROFILE: "og", AWS_REGION: "us-west-2", AWS_CONFIG_FILE: "/c" } });
		expect(posts[posts.length - 1]).toEqual({ type: "sign-in-done", loginId: "L", ok: true });
	});

	it("leaves the bearer token path and other providers alone", async () => {
		const store = new Map<string, unknown>();
		const bearer = await run(bedrockRuntime(store), "amazon-bedrock", [{ value: "bearer-token" }, { value: "tok", env: { AWS_REGION: "us-west-2" } }]);
		expect(bearer.prompts.map((p) => p.kind ?? null)).toEqual([null, null]);
		expect(store.get("amazon-bedrock")).toEqual({ type: "api_key", key: "tok" });

		const other = await run(bedrockRuntime(store), "someone-else", [{ value: "aws-profile" }, { value: "x" }]);
		expect(other.prompts.map((p) => p.kind ?? null)).toEqual([null, null]);
	});

	it("stores the profile as the runtime saved it when nothing extra was given", async () => {
		const store = new Map<string, unknown>();
		await run(bedrockRuntime(store), "amazon-bedrock", [{ value: "aws-profile" }, { value: "sandbox" }]);
		expect(store.get("amazon-bedrock")).toEqual({ type: "api_key", env: { AWS_PROFILE: "sandbox" } });
	});

	it("only adds to an env-only profile credential", () => {
		expect(withBedrockProfileEnv({ type: "api_key", env: { AWS_PROFILE: "p" } }, { AWS_REGION: "r" })).toEqual({ type: "api_key", env: { AWS_PROFILE: "p", AWS_REGION: "r" } });
		expect(withBedrockProfileEnv({ type: "api_key", key: "k" }, { AWS_REGION: "r" })).toBeUndefined();
		expect(withBedrockProfileEnv(undefined, { AWS_REGION: "r" })).toBeUndefined();
	});
});

describe("the harness worker's AWS file variables", () => {
	it("lifts only the file variables of a stored Bedrock profile", () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ "amazon-bedrock": { type: "api_key", env: { AWS_PROFILE: "p", AWS_REGION: "r", AWS_CONFIG_FILE: "/c" } }, anthropic: { type: "api_key", key: "sk-fake" } }),
		);
		expect(bedrockWorkerEnv(tmp)).toEqual({ AWS_CONFIG_FILE: "/c" });
	});

	it("is empty without a Bedrock sign-in or an auth.json", () => {
		expect(bedrockWorkerEnv(tmp)).toEqual({});
		writeFileSync(join(tmp, "auth.json"), JSON.stringify({ "amazon-bedrock": { type: "api_key", key: "tok" } }));
		expect(bedrockWorkerEnv(tmp)).toEqual({});
	});
});

describe("the host's Bedrock profile sign-in", () => {
	/** A worker whose Bedrock sign-in asks for the method, then the profile name, as pi-ai's does. */
	function bedrockWorker() {
		let handlers: HarnessSignInHandlers | null = null;
		let finish: ((r: HarnessSignInResult) => void) | null = null;
		const answers: unknown[] = [];
		const worker: SignInWorker & { answers: unknown[] } = {
			answers,
			signInProviders: async () => [{ id: "amazon-bedrock", name: "Amazon Bedrock", apiKey: { name: "AWS credentials or bearer token" } }],
			signIn: (_loginId, _request, h) => {
				handlers = h;
				h.onPrompt({ id: "m", type: "select", message: "Method", options: [{ id: "aws-profile", label: "AWS profile" }] });
				return new Promise((r) => (finish = r));
			},
			answerSignIn: (_loginId, promptId, answer) => {
				answers.push(answer);
				// The real worker answers over a message port: never inside this call.
				setTimeout(() => {
					handlers?.onPromptClosed(promptId);
					if (promptId === "m") handlers?.onPrompt({ id: "p", type: "text", message: "Enter AWS profile name", kind: "aws-profile" });
					else finish?.({ ok: true });
				}, 0);
			},
			cancelSignIn: () => {},
			terminate: async () => {},
		};
		return worker;
	}

	it("names a new account after its AWS profile and passes only the allowed extras to the worker", async () => {
		const root = join(tmp, "accounts");
		const worker = bedrockWorker();
		const signIns = new HarnessSignIns({ root, worker: () => worker, push: () => {}, accountsChanged: () => {} });
		const session = await signIns.open(null);
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.phase).toBe("choose"));
		signIns.start(session.sessionId, "amazon-bedrock", "api_key");
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.prompt?.id).toBe("m"));
		signIns.answer(session.sessionId, "m", "aws-profile", { AWS_REGION: "ignored-here" });
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.prompt?.id).toBe("p"));
		signIns.answer(session.sessionId, "p", "og-aws-claude-code", { AWS_REGION: "us-west-2", AWS_SECRET_ACCESS_KEY: "no" });
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.phase).toBe("succeeded"));
		expect(worker.answers).toEqual([{ value: "aws-profile" }, { value: "og-aws-claude-code", env: { AWS_REGION: "us-west-2" } }]);
		expect(listHarnessAccounts(root).accounts.map((a) => a.label)).toEqual(["Amazon Bedrock · og-aws-claude-code"]);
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
	it("forces HTTP/1.1 in every worker, over the account's own env", () => {
		// Bun's node:http2 client drops Bedrock streams in bursts; HTTP/1.1 does not.
		expect(harnessWorkerEnv({ PATH: "/bin" }, undefined, "/a").AWS_BEDROCK_FORCE_HTTP1).toBe("1");
		expect(harnessWorkerEnv({ PATH: "/bin" }, { AWS_BEDROCK_FORCE_HTTP1: "0" }, "/a").AWS_BEDROCK_FORCE_HTTP1).toBe("1");
	});

	it("keeps the switch and the account's AWS files out of the agent's shell", () => {
		expect(piOnlyEnvKeys({ AWS_CONFIG_FILE: "/f", OPENAI_BASE_URL: "http://proxy" })).toEqual(["AWS_CONFIG_FILE", "AWS_BEDROCK_FORCE_HTTP1"]);
		const worker = harnessWorkerEnv({ PATH: "/bin" }, { AWS_CONFIG_FILE: "/f" }, "/a");
		const shell = bashEnv(worker, { taskEnv: {}, taskEnvUnset: piOnlyEnvKeys({ AWS_CONFIG_FILE: "/f" }) });
		expect(shell).not.toHaveProperty("AWS_BEDROCK_FORCE_HTTP1");
		expect(shell).not.toHaveProperty("AWS_CONFIG_FILE");
	});
});
