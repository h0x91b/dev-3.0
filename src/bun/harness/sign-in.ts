/**
 * dev3 harness sign-in sessions on the host: one per open sign-in modal. A session owns a worker of
 * its own (`harnessSignInWorker`), lists the providers through it, runs one sign-in at a time and
 * relays its prompts and events as `HarnessSignInState`. A new account is registered only when a
 * sign-in in it succeeds; otherwise its dir is discarded when the session closes.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type HarnessSignInMethod,
	type HarnessSignInProvider,
	type HarnessSignInState,
	harnessSignInChoices,
	harnessSignInLabel,
} from "../../shared/harness-accounts";
import { bedrockProfileEnv } from "../../shared/aws-profiles";
import type { HarnessSignInHandlers, HarnessSignInResult } from "./account-worker";
import {
	createHarnessAccountDir,
	discardHarnessAccountDir,
	harnessAccountDir,
	harnessKeyInPlace,
	isRegisteredHarnessAccount,
	noteHarnessKeyReplaced,
	registerHarnessAccount,
} from "./accounts";
import type { HarnessAccount } from "./runner";
import { createLogger } from "../logger";

const log = createLogger("harness-sign-in");

/** The worker calls a session makes; `HarnessAccountWorker` satisfies it. */
export interface SignInWorker {
	signInProviders(): Promise<HarnessSignInProvider[]>;
	signIn(loginId: string, request: { providerId: string; method: HarnessSignInMethod; deviceId: string }, handlers: HarnessSignInHandlers): Promise<HarnessSignInResult>;
	answerSignIn(loginId: string, promptId: string, answer: { value: string; env?: Record<string, string> } | { cancel: true }): void;
	cancelSignIn(loginId: string): void;
	terminate(reason?: string): Promise<void>;
}

export interface SignInDeps {
	root: string;
	worker: (account: HarnessAccount) => SignInWorker;
	push: (state: HarnessSignInState) => void;
	/** A sign-in landed in `accountId` (new or existing). */
	accountsChanged: (accountId: string) => void;
	/** A session no one closed (its window went away) ends after this long. */
	maxSessionMs?: number;
	/** How long a closing session waits for a cancelled sign-in to release its callback port. */
	cancelGraceMs?: number;
}

const MAX_SESSION_MS = 30 * 60_000;
const CANCEL_GRACE_MS = 3_000;

/** A provider's failure in dev3's words: the runtime's own messages may name it. */
export function signInFailure(message: string): { error: string; busyPort: number | null } {
	const port = /\bPort (\d+) is in use\b/i.exec(message) ?? /EADDRINUSE\b.*?:(\d+)\b/.exec(message);
	return { error: message.replace(/\bpi\b/gi, "dev3"), busyPort: port ? Number(port[1]) : null };
}

interface Session {
	state: HarnessSignInState;
	worker: SignInWorker;
	loginId: string | null;
	/** The running sign-in's outcome, settled once the worker's flow has cleaned up. */
	running: Promise<unknown> | null;
	expiry: ReturnType<typeof setTimeout>;
	/** The AWS profile a Bedrock sign-in answered with: it names the new account, which would otherwise read like every other. */
	awsProfile: string | null;
	/** The API key an API-key sign-in is about to replace, as `harnessKeyPrint`. */
	replaces: string | null;
}

/** A stable id for this install, which some providers ask a sign-in to name (OpenAI's agent host id). */
export function harnessDeviceId(root: string): string {
	const file = join(root, "device-id");
	try {
		const id = readFileSync(file, "utf8").trim();
		if (/^[0-9a-f-]{36}$/i.test(id)) return id;
	} catch {
		// first sign-in: mint one below
	}
	const id = randomUUID();
	mkdirSync(root, { recursive: true, mode: 0o700 });
	writeFileSync(file, id, { mode: 0o600 });
	return id;
}

function freshState(sessionId: string, accountId: string, isNew: boolean): HarnessSignInState {
	return {
		sessionId,
		accountId,
		isNew,
		phase: "loading",
		providers: [],
		providerId: null,
		method: null,
		authUrl: null,
		deviceCode: null,
		progress: null,
		info: null,
		prompt: null,
		error: null,
		busyPort: null,
		replacesKey: false,
	};
}

export class HarnessSignIns {
	private readonly sessions = new Map<string, Session>();
	constructor(private readonly deps: SignInDeps) {}

	get(sessionId: string): HarnessSignInState | null {
		return this.sessions.get(sessionId)?.state ?? null;
	}

	/** Opens a session on `accountId`, or on a new, still unregistered account when null. */
	async open(accountId: string | null): Promise<HarnessSignInState> {
		const { root } = this.deps;
		if (accountId !== null && !isRegisteredHarnessAccount(accountId, root)) throw new Error(`Unknown dev3 harness account ${accountId}`);
		const id = accountId ?? createHarnessAccountDir(root);
		let worker: SignInWorker;
		try {
			worker = this.deps.worker({ id, agentDir: harnessAccountDir(root, id) });
		} catch (error) {
			if (accountId === null) discardHarnessAccountDir(id, root);
			throw error;
		}
		const sessionId = randomUUID();
		const session: Session = {
			state: freshState(sessionId, id, accountId === null),
			worker,
			loginId: null,
			running: null,
			awsProfile: null,
			replaces: null,
			expiry: setTimeout(() => void this.close(sessionId), this.deps.maxSessionMs ?? MAX_SESSION_MS),
		};
		this.sessions.set(sessionId, session);
		void worker.signInProviders().then(
			(providers) => this.update(sessionId, { phase: "choose", providers: harnessSignInChoices(providers) }),
			(error) => this.update(sessionId, { phase: "failed", ...signInFailure(String((error as Error)?.message ?? error)) }),
		);
		return session.state;
	}

	/** Starts a sign-in; one runs per session at a time. */
	start(sessionId: string, providerId: string, method: HarnessSignInMethod): HarnessSignInState {
		const session = this.require(sessionId);
		if (session.loginId) throw new Error("A sign-in is already running");
		const provider = session.state.providers.find((p) => p.id === providerId);
		if (!provider || (method === "oauth" ? !provider.oauth : !provider.apiKey)) throw new Error(`${providerId} has no ${method} sign-in`);
		const deviceId = harnessDeviceId(this.deps.root);
		const loginId = randomUUID();
		session.loginId = loginId;
		session.awsProfile = null;
		session.replaces = method === "oauth" ? null : harnessKeyInPlace(session.state.accountId, providerId, this.deps.root);
		this.update(sessionId, {
			phase: "running",
			providerId,
			method,
			authUrl: null,
			deviceCode: null,
			progress: null,
			info: null,
			prompt: null,
			error: null,
			busyPort: null,
			replacesKey: session.replaces !== null,
		});
		const live = () => this.sessions.get(sessionId)?.loginId === loginId;
		const ended = (current: Session | undefined) => {
			if (!current || current.loginId !== loginId) return null;
			current.loginId = null;
			current.running = null;
			return current;
		};
		session.running = session.worker
			.signIn(loginId, { providerId, method, deviceId }, {
				onPrompt: (prompt) => live() && this.update(sessionId, { prompt }),
				onPromptClosed: (promptId) => live() && this.sessions.get(sessionId)?.state.prompt?.id === promptId && this.update(sessionId, { prompt: null }),
				onEvent: (event) => {
					if (!live()) return;
					if (event.type === "auth_url") this.update(sessionId, { authUrl: { url: event.url, instructions: event.instructions } });
					else if (event.type === "device_code") this.update(sessionId, { deviceCode: { userCode: event.userCode, verificationUri: event.verificationUri } });
					else if (event.type === "progress") this.update(sessionId, { progress: event.message });
					else this.update(sessionId, { info: { message: event.message, links: event.links } });
				},
			})
			.then((result) => {
				if (!ended(this.sessions.get(sessionId))) return;
				if (result.ok) this.succeeded(sessionId, provider, method);
				else if (result.cancelled) this.update(sessionId, { phase: "choose", prompt: null, progress: null });
				else this.update(sessionId, { phase: "failed", prompt: null, ...signInFailure(result.error ?? "The sign-in failed") });
			})
			.catch((error: unknown) => {
				ended(this.sessions.get(sessionId));
				if (this.sessions.has(sessionId)) this.update(sessionId, { phase: "failed", prompt: null, progress: null, ...signInFailure(String((error as Error)?.message ?? error)) });
			});
		return this.require(sessionId).state;
	}

	/** The user's answer to the shown prompt. Never stored: it goes to the worker as is. */
	answer(sessionId: string, promptId: string, value: string | null, env?: Record<string, string>): void {
		const session = this.require(sessionId);
		if (!session.loginId || session.state.prompt?.id !== promptId) return;
		// Another window may have put a key there since the sign-in began.
		if (session.replaces && session.state.providerId) session.replaces = harnessKeyInPlace(session.state.accountId, session.state.providerId, this.deps.root) ?? session.replaces;
		const isProfile = session.state.prompt.kind === "aws-profile";
		const extra = isProfile ? bedrockProfileEnv(env) : {};
		if (isProfile && value !== null) session.awsProfile = value.trim() || null;
		session.worker.answerSignIn(session.loginId, promptId, value === null ? { cancel: true } : { value, ...(Object.keys(extra).length ? { env: extra } : {}) });
		this.update(sessionId, { prompt: null });
	}

	/** Stops the running sign-in; the session goes back to choosing. */
	cancel(sessionId: string): void {
		const session = this.require(sessionId);
		if (session.loginId) session.worker.cancelSignIn(session.loginId);
	}

	/** Back to the provider list after a failure. */
	reset(sessionId: string): HarnessSignInState {
		const session = this.require(sessionId);
		if (session.loginId) throw new Error("A sign-in is still running");
		if (session.state.providers.length === 0) throw new Error("No providers to choose from");
		return this.update(sessionId, { phase: "choose", error: null, busyPort: null, prompt: null, progress: null, authUrl: null, deviceCode: null, info: null });
	}

	/**
	 * Ends the session: a running sign-in is cancelled and given a moment to close its callback
	 * server (a terminated worker would leave that socket bound — for ChatGPT it is the Codex CLI's
	 * port 1455), then the worker goes, and a new account that never signed in is discarded.
	 */
	async close(sessionId: string): Promise<void> {
		const session = this.sessions.get(sessionId);
		if (!session) return;
		this.sessions.delete(sessionId);
		clearTimeout(session.expiry);
		if (session.loginId && session.running) {
			session.worker.cancelSignIn(session.loginId);
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([session.running, new Promise((resolve) => (timer = setTimeout(resolve, this.deps.cancelGraceMs ?? CANCEL_GRACE_MS)))]);
			clearTimeout(timer);
		}
		await session.worker.terminate("the sign-in closed");
		if (session.state.isNew) discardHarnessAccountDir(session.state.accountId, this.deps.root);
	}

	async closeAll(): Promise<void> {
		await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
	}

	/** Closes every session on an account, before the account itself goes. */
	async closeForAccount(accountId: string): Promise<void> {
		const ids = [...this.sessions].filter(([, session]) => session.state.accountId === accountId).map(([id]) => id);
		await Promise.all(ids.map((id) => this.close(id)));
	}

	private succeeded(sessionId: string, provider: HarnessSignInProvider, method: HarnessSignInMethod): void {
		const session = this.require(sessionId);
		if (session.state.isNew) {
			const label =
				method === "oauth" ? harnessSignInLabel(provider) : session.awsProfile ? `${provider.name} · ${session.awsProfile}` : (provider.apiKey?.name ?? provider.name);
			registerHarnessAccount(session.state.accountId, label, this.deps.root);
			// Registered now: closing the session must keep it.
			session.state = { ...session.state, isNew: false };
		}
		try {
			if (session.replaces) noteHarnessKeyReplaced(session.state.accountId, provider.id, session.replaces, this.deps.root);
		} catch (error) {
			// The key itself is saved: its subagents ask, as they would for a key from outside.
			log.warn("Could not note that the user replaced an API key", { error: String(error) });
		}
		this.update(sessionId, { phase: "succeeded", prompt: null, progress: null, error: null });
		this.deps.accountsChanged(session.state.accountId);
	}

	private require(sessionId: string): Session {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("This sign-in has ended");
		return session;
	}

	private update(sessionId: string, patch: Partial<HarnessSignInState>): HarnessSignInState {
		const session = this.sessions.get(sessionId);
		if (!session) return freshState(sessionId, "", false);
		session.state = { ...session.state, ...patch };
		this.deps.push(session.state);
		return session.state;
	}
}
