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
	harnessSignInLabel,
	sortSignInProviders,
} from "../../shared/harness-accounts";
import type { HarnessSignInHandlers, HarnessSignInResult } from "./account-worker";
import {
	createHarnessAccountDir,
	discardHarnessAccountDir,
	harnessAccountDir,
	isRegisteredHarnessAccount,
	registerHarnessAccount,
} from "./accounts";
import type { HarnessAccount } from "./runner";

/** The worker calls a session makes; `HarnessAccountWorker` satisfies it. */
export interface SignInWorker {
	signInProviders(): Promise<HarnessSignInProvider[]>;
	signIn(loginId: string, request: { providerId: string; method: HarnessSignInMethod; deviceId: string }, handlers: HarnessSignInHandlers): Promise<HarnessSignInResult>;
	answerSignIn(loginId: string, promptId: string, answer: { value: string } | { cancel: true }): void;
	cancelSignIn(loginId: string): void;
	terminate(reason?: string): Promise<void>;
}

export interface SignInDeps {
	root: string;
	worker: (account: HarnessAccount) => SignInWorker;
	push: (state: HarnessSignInState) => void;
	accountsChanged: () => void;
	/** A session no one closed (its window went away) ends after this long. */
	maxSessionMs?: number;
}

const MAX_SESSION_MS = 30 * 60_000;

interface Session {
	state: HarnessSignInState;
	worker: SignInWorker;
	loginId: string | null;
	expiry: ReturnType<typeof setTimeout>;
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
			expiry: setTimeout(() => void this.close(sessionId), this.deps.maxSessionMs ?? MAX_SESSION_MS),
		};
		this.sessions.set(sessionId, session);
		void worker.signInProviders().then(
			(providers) => this.update(sessionId, { phase: "choose", providers: sortSignInProviders(providers) }),
			(error) => this.update(sessionId, { phase: "failed", error: String((error as Error)?.message ?? error) }),
		);
		return session.state;
	}

	/** Starts a sign-in; one runs per session at a time. */
	start(sessionId: string, providerId: string, method: HarnessSignInMethod): HarnessSignInState {
		const session = this.require(sessionId);
		if (session.loginId) throw new Error("A sign-in is already running");
		const provider = session.state.providers.find((p) => p.id === providerId);
		if (!provider || (method === "oauth" ? !provider.oauth : !provider.apiKey)) throw new Error(`${providerId} has no ${method} sign-in`);
		const loginId = randomUUID();
		session.loginId = loginId;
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
		});
		const live = () => this.sessions.get(sessionId)?.loginId === loginId;
		void session.worker
			.signIn(loginId, { providerId, method, deviceId: harnessDeviceId(this.deps.root) }, {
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
				const current = this.sessions.get(sessionId);
				if (!current || current.loginId !== loginId) return;
				current.loginId = null;
				if (result.ok) this.succeeded(sessionId, provider, method);
				else if (result.cancelled) this.update(sessionId, { phase: "choose", prompt: null, progress: null });
				else this.update(sessionId, { phase: "failed", prompt: null, error: result.error ?? "The sign-in failed" });
			});
		return this.require(sessionId).state;
	}

	/** The user's answer to the shown prompt. Never stored: it goes to the worker as is. */
	answer(sessionId: string, promptId: string, value: string | null): void {
		const session = this.require(sessionId);
		if (!session.loginId || session.state.prompt?.id !== promptId) return;
		session.worker.answerSignIn(session.loginId, promptId, value === null ? { cancel: true } : { value });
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
		return this.update(sessionId, { phase: "choose", error: null, prompt: null, progress: null, authUrl: null, deviceCode: null, info: null });
	}

	/** Ends the session: a running sign-in stops, its worker goes, and a new account that never signed in is discarded. */
	async close(sessionId: string): Promise<void> {
		const session = this.sessions.get(sessionId);
		if (!session) return;
		this.sessions.delete(sessionId);
		clearTimeout(session.expiry);
		if (session.loginId) session.worker.cancelSignIn(session.loginId);
		await session.worker.terminate("the sign-in closed");
		if (session.state.isNew) discardHarnessAccountDir(session.state.accountId, this.deps.root);
	}

	async closeAll(): Promise<void> {
		await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
	}

	private succeeded(sessionId: string, provider: HarnessSignInProvider, method: HarnessSignInMethod): void {
		const session = this.require(sessionId);
		if (session.state.isNew) {
			const label = method === "oauth" ? harnessSignInLabel(provider) : (provider.apiKey?.name ?? provider.name);
			registerHarnessAccount(session.state.accountId, label, this.deps.root);
			// Registered now: closing the session must keep it.
			session.state = { ...session.state, isNew: false };
		}
		this.update(sessionId, { phase: "succeeded", prompt: null, progress: null, error: null });
		this.deps.accountsChanged();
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
