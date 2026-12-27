/**
 * Signs in to AWS again for dev3 Agent chats on Amazon Bedrock: runs `aws sso login` on the computer dev3 runs on, once per
 * SSO session however many chats wait for it, and lets every one of them go on when it succeeds.
 * Decision: `decisions/2026/12/26/aws-sign-in-from-a-chat.md`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { awsSsoLogin } from "../../shared/aws-profiles";
import { type AwsSignInError, type AwsSignInState, readAwsSignInOutput } from "../../shared/aws-sign-in";
import { createLogger } from "../logger";

const log = createLogger("aws-sign-in");

/** AWS lets a sign-in page expire after about this long. */
const LOGIN_LIMIT_MS = 10 * 60_000;
/** Nobody touched the computer for this long: a browser window would open for no one. */
const AWAY_SECONDS = 5 * 60;
/** How long the last output may take after the command ended. A browser it opened can hold the pipe for hours. */
const OUTPUT_GRACE_MS = 500;

export interface AwsSignInChat {
	projectId: string;
	taskId: string;
	runId: string;
}

interface LoginProcess {
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	exited: Promise<number>;
	kill(): void;
}

export interface AwsSignInDeps {
	/** The AWS profile the account's Bedrock sign-in uses, and the config file it names when not `~/.aws/config`. */
	profile: (accountId: string) => { name: string; configFile?: string };
	findCli: () => Promise<string | null>;
	spawn: (command: string[], env: Record<string, string>) => LoginProcess;
	/** Goes on with the reply that failed, if it is still the chat's newest. */
	resume: (chat: AwsSignInChat) => Promise<boolean>;
	changed: () => void;
	/** Whether this dev3 has a browser of its own to open, rather than serving one elsewhere. */
	hasBrowser: () => boolean;
	userIdleSeconds: () => Promise<number | null>;
	home?: string;
	limitMs?: number;
}

interface Login {
	state: AwsSignInState;
	process?: LoginProcess;
	/** The replies that waited for it when it failed, by run id. */
	failedFor?: Set<string>;
}

export class AwsSignIns {
	/** By SSO session. A finished one is gone; a failed one stays until the next try. */
	private readonly logins = new Map<string, Login>();
	/** By chat, its reply that waits for a sign-in. */
	private readonly waiting = new Map<string, AwsSignInChat & { key: string }>();

	/** SSO sessions whose sign-in was cancelled, failed or timed out: only a click opens the next one. */
	private readonly declined = new Set<string>();

	constructor(private readonly deps: AwsSignInDeps) {}

	/** The SSO session of the account's profile. `key` is null when the AWS config has none for it. */
	private target(accountId: string): { key: string; login: { profile: string } | null; configFile?: string } {
		const { name, configFile } = this.deps.profile(accountId);
		const file = configFile ?? join(this.deps.home ?? homedir(), ".aws", "config");
		let login: ReturnType<typeof awsSsoLogin> = null;
		try {
			login = awsSsoLogin(readFileSync(file, "utf8"), name);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") log.warn("Could not read the AWS config for a sign-in", { error: (error as NodeJS.ErrnoException)?.code ?? "unknown" });
		}
		return { key: `${file}\n${login ? login.session : `profile ${name}`}`, login, configFile };
	}

	/** What the card of reply `runId` shows: a failure only where that reply waited for the sign-in that failed. */
	state(accountId: string, runId: string): AwsSignInState | null {
		const login = this.logins.get(this.target(accountId).key);
		return login && (login.state.phase === "running" || login.failedFor?.has(runId)) ? login.state : null;
	}

	/** A reply just ended on this. The sign-in opens by itself where the user is there to finish it, as in a terminal agent. */
	async sessionEnded(chat: AwsSignInChat, accountId: string, again: boolean): Promise<void> {
		const { key } = this.target(accountId);
		this.waiting.set(chat.taskId, { ...chat, key });
		// A reply that went on and failed the same way must not open one window after another.
		if (again || this.declined.has(key) || !this.deps.hasBrowser()) return;
		const idle = await this.deps.userIdleSeconds();
		if (idle !== null && idle > AWAY_SECONDS) return;
		// Meanwhile the user may have cancelled, or a sign-in may have let this chat go on.
		if (this.declined.has(key) || this.waiting.get(chat.taskId)?.runId !== chat.runId) return;
		if (this.logins.get(key)?.state.phase !== "running") await this.start(chat, accountId, true);
	}

	/** `onHost`: the page opens in this computer's browser. Otherwise AWS gives a link and a code that work on any device. */
	async start(chat: AwsSignInChat, accountId: string, onHost: boolean): Promise<void> {
		const { key, login, configFile } = this.target(accountId);
		const taskId = chat.taskId.slice(0, 8);
		this.waiting.set(chat.taskId, { ...chat, key });
		this.declined.delete(key);
		const running = this.logins.get(key);
		if (running?.state.phase === "running") {
			if (running.state.onHost === onHost) return;
			this.stop(key);
		}
		const entry: Login = { state: { phase: "running", onHost } };
		this.logins.set(key, entry);
		this.deps.changed();
		const fail = (error: AwsSignInError) => {
			if (this.logins.get(key) !== entry) return;
			entry.state = { phase: "failed", error };
			entry.failedFor = new Set([...this.waiting.values()].filter((other) => other.key === key).map(({ runId }) => runId));
			// The other two open no page: trying again only says what is missing.
			if (error === "failed" || error === "timeout") this.declined.add(key);
			this.deps.changed();
		};
		if (!login) return fail("no-sso-profile");
		const cli = await this.deps.findCli().catch((error) => {
			log.warn("Could not look for the AWS CLI", { taskId, error: String((error as Error)?.message ?? error) });
			return null;
		});
		if (!cli) return fail("no-cli");
		if (this.logins.get(key) !== entry) return;
		// The agent's requests read the account's own file or `~/.aws`, whatever dev3's shell had set.
		const env = { AWS_CONFIG_FILE: configFile ?? ENV_UNSET };
		void this.run(taskId, key, entry, [cli, "sso", "login", "--profile", login.profile], env).then(async (error) => {
			if (this.logins.get(key) !== entry) return;
			if (error) return fail(error);
			this.logins.delete(key);
			this.deps.changed();
			await this.resumeAll(key);
		}).catch((error) => {
			log.warn("An AWS sign-in could not run", { taskId, error: String((error as Error)?.message ?? error) });
			fail("failed");
		});
	}

	private async run(taskId: string, key: string, entry: Login, command: string[], env: Record<string, string>): Promise<AwsSignInError | null> {
		const onHost = entry.state.phase === "running" && entry.state.onHost;
		const deadline = Date.now() + (this.deps.limitMs ?? LOGIN_LIMIT_MS);
		// An AWS CLI before 2.22 knows no `--use-device-code`: it always signs in that way.
		const attempts = onHost ? [[]] : [["--no-browser", "--use-device-code"], ["--no-browser"]];
		for (const flags of attempts) {
			// Cancelled between two attempts: a second process would belong to nobody.
			if (this.logins.get(key) !== entry) return "failed";
			const process = this.deps.spawn([...command, ...flags], env);
			entry.process = process;
			let output = "";
			let errors = "";
			const read = async (stream: ReadableStream<Uint8Array>, shown: boolean) => {
				const decoder = new TextDecoder();
				for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
					const text = decoder.decode(chunk, { stream: true });
					if (shown) output += text;
					else errors += text;
					if (this.logins.get(key) !== entry || entry.state.phase !== "running") continue;
					const { url, code } = readAwsSignInOutput(output);
					if (url === entry.state.url && code === entry.state.code) continue;
					entry.state = { phase: "running", onHost, ...(url ? { url } : {}), ...(code ? { code } : {}) };
					this.deps.changed();
				}
			};
			let late = false;
			const timer = setTimeout(() => {
				late = true;
				process.kill();
			}, Math.max(0, deadline - Date.now()));
			const reads = Promise.all([read(process.stdout, true), read(process.stderr, false)]).catch((error) => log.warn("Could not read an AWS sign-in's output", { taskId, error: String((error as Error)?.message ?? error) }));
			const exit = await process.exited.finally(() => clearTimeout(timer));
			await Promise.race([reads, new Promise((resolve) => setTimeout(resolve, OUTPUT_GRACE_MS))]);
			if (exit === 0) return null;
			if (late) return "timeout";
			// Its words may name the account or a URL: only the exit code is logged.
			if (this.logins.get(key) === entry) log.warn("aws sso login failed", { exit, taskId });
			if (!/unknown options/i.test(output + errors)) return "failed";
		}
		return "failed";
	}

	private async resumeAll(key: string): Promise<void> {
		for (const [taskId, { key: own, ...chat }] of [...this.waiting]) {
			if (own !== key) continue;
			this.waiting.delete(taskId);
			const refused = await this.deps.resume(chat).then((went) => (went ? null : "it no longer waits"), (error) => String((error as Error)?.message ?? error));
			if (refused) log.warn("A chat did not go on after an AWS sign-in", { taskId: taskId.slice(0, 8), error: refused });
		}
	}

	private stop(key: string): void {
		const entry = this.logins.get(key);
		this.logins.delete(key);
		entry?.process?.kill();
	}

	cancel(accountId: string): void {
		const { key } = this.target(accountId);
		this.declined.add(key);
		this.stop(key);
		this.deps.changed();
	}

	closeAll(): void {
		for (const key of [...this.logins.keys()]) this.stop(key);
		this.waiting.clear();
	}
}
