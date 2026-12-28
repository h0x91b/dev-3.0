/**
 * The worker side of a dev3 harness sign-in: the bundled runtime's own login flows
 * (`ModelRuntime.login`), relayed to the host as prompts and events instead of a terminal.
 * Runs only inside a harness worker, against the account's own agent dir.
 */
import { bedrockProfileEnv } from "../../shared/aws-profiles";
import type { HarnessSignInMethod, HarnessSignInPrompt, HarnessSignInProvider } from "../../shared/harness-accounts";
import type { HarnessSignInEvent, WorkerToHost } from "./protocol";

/** The slice of pi's `ModelRuntime` a sign-in needs; structural, so a test passes a fake. */
export interface SignInRuntime {
	getProviders(): readonly {
		id: string;
		name: string;
		auth: {
			oauth?: { name: string; loginLabel?: string; isSubscription?: boolean };
			apiKey?: { name: string; login?: unknown };
		};
	}[];
	login(
		providerId: string,
		type: HarnessSignInMethod,
		interaction: {
			signal: AbortSignal;
			prompt(prompt: SignInRuntimePrompt): Promise<string>;
			notify(event: { type: string } & Record<string, unknown>): void;
		},
		options?: { getDeviceId?: () => string; agentName?: string },
	): Promise<unknown>;
	logout(providerId: string): Promise<void>;
	/** pi's credential store, to add an AWS profile sign-in's region and file to what its login saved. */
	credentials?: {
		modify(providerId: string, fn: (current: unknown) => unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
	};
}

/** The name a provider's consent page and app list show; without it pi introduces dev3 as "Pi". */
export const SIGN_IN_APP_NAME = "dev3";

/** pi-ai's Bedrock provider and the option its "select" prompt offers for a named AWS profile. */
const BEDROCK = "amazon-bedrock";
const BEDROCK_PROFILE_OPTION = "aws-profile";

/** The saved credential with `extra` added to its env; anything but an env-only api_key one stays as it is. */
export function withBedrockProfileEnv(current: unknown, extra: Record<string, string>): unknown {
	if (!current || typeof current !== "object") return undefined;
	const credential = current as { type?: unknown; key?: unknown; env?: Record<string, string> };
	if (credential.type !== "api_key" || credential.key || !credential.env?.AWS_PROFILE) return undefined;
	return { ...credential, env: { ...credential.env, ...extra } };
}

export type SignInRuntimePrompt = { signal?: AbortSignal } & (
	| { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
	| { type: "select"; message: string; options: readonly { id: string; label: string; description?: string }[] }
);

export function signInProviders(runtime: SignInRuntime): HarnessSignInProvider[] {
	return runtime.getProviders().flatMap((p) => {
		const oauth = p.auth.oauth;
		const apiKey = p.auth.apiKey?.login ? p.auth.apiKey : undefined;
		if (!oauth && !apiKey) return [];
		return [
			{
				id: p.id,
				name: p.name,
				...(oauth ? { oauth: { name: oauth.name, label: oauth.loginLabel ?? null, subscription: oauth.isSubscription === true } } : {}),
				...(apiKey ? { apiKey: { name: apiKey.name } } : {}),
			},
		];
	});
}

/** The provider's event, narrowed to plain data the host can show; anything else is dropped. */
export function toSignInEvent(event: { type: string } & Record<string, unknown>): HarnessSignInEvent | null {
	const str = (value: unknown) => (typeof value === "string" ? value : undefined);
	if (event.type === "auth_url" && str(event.url)) return { type: "auth_url", url: str(event.url)!, instructions: str(event.instructions) };
	if (event.type === "device_code" && str(event.userCode) && str(event.verificationUri)) {
		return { type: "device_code", userCode: str(event.userCode)!, verificationUri: str(event.verificationUri)! };
	}
	if (event.type === "progress" && str(event.message)) return { type: "progress", message: str(event.message)! };
	if (event.type === "info" && str(event.message)) {
		const links = Array.isArray(event.links)
			? event.links.flatMap((l: { url?: unknown; label?: unknown }) => (str(l?.url) ? [{ url: str(l.url)!, label: str(l.label) }] : []))
			: [];
		return { type: "info", message: str(event.message)!, links };
	}
	return null;
}

export interface SignInHandle {
	answer(promptId: string, value: string | undefined, cancel: boolean, env?: Record<string, string>): void;
	cancel(): void;
	done: Promise<void>;
}

/**
 * Runs one sign-in. Every prompt goes out with its own id and waits for `answer`; the flow's
 * own abort (a browser callback beating a pasted code) closes it. `cancel` aborts the whole flow.
 */
export function runSignIn(
	runtime: SignInRuntime,
	request: { loginId: string; providerId: string; method: HarnessSignInMethod; deviceId: string },
	post: (message: WorkerToHost) => void,
): SignInHandle {
	const { loginId } = request;
	const controller = new AbortController();
	const waiting = new Map<string, { resolve: (value: string, env?: Record<string, string>) => void; reject: (error: Error) => void }>();
	let prompts = 0;
	// Bedrock asks "which method" (select), then the profile name (text): only that text prompt gets dev3's form.
	let bedrockProfileChosen = false;
	let profileEnv: Record<string, string> = {};

	const prompt = (raw: SignInRuntimePrompt): Promise<string> => {
		const id = `${loginId}-p${++prompts}`;
		const shown: HarnessSignInPrompt = { id, type: raw.type, message: raw.message };
		if ("placeholder" in raw && raw.placeholder) shown.placeholder = raw.placeholder;
		if (raw.type === "select") shown.options = raw.options.map((o) => ({ id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}) }));
		const isProfilePrompt = request.providerId === BEDROCK && raw.type === "text" && bedrockProfileChosen;
		if (isProfilePrompt) shown.kind = "aws-profile";
		const isMethodPrompt = request.providerId === BEDROCK && raw.type === "select";
		return new Promise<string>((resolve, reject) => {
			const close = (error: Error) => {
				if (!waiting.delete(id)) return;
				post({ type: "sign-in-prompt-closed", loginId, promptId: id });
				reject(error);
			};
			waiting.set(id, {
				resolve: (value, env) => {
					waiting.delete(id);
					if (isMethodPrompt) bedrockProfileChosen = value === BEDROCK_PROFILE_OPTION;
					if (isProfilePrompt) {
						bedrockProfileChosen = false;
						profileEnv = bedrockProfileEnv(env);
					}
					resolve(value);
				},
				reject: (error) => {
					waiting.delete(id);
					reject(error);
				},
			});
			for (const signal of [raw.signal, controller.signal]) {
				if (signal?.aborted) return close(new Error("Login cancelled"));
				signal?.addEventListener("abort", () => close(new Error("Login cancelled")), { once: true });
			}
			post({ type: "sign-in-prompt", loginId, prompt: shown });
		});
	};

	const done = runtime
		.login(
			request.providerId,
			request.method,
			{
				signal: controller.signal,
				prompt,
				notify: (event) => {
					const shown = toSignInEvent(event);
					if (shown) post({ type: "sign-in-event", loginId, event: shown });
				},
			},
			{ getDeviceId: () => request.deviceId, agentName: SIGN_IN_APP_NAME },
		)
		.then(async () => {
			if (Object.keys(profileEnv).length === 0) return;
			if (!runtime.credentials) throw new Error("This runtime cannot store the AWS profile's region or file");
			await runtime.credentials.modify(BEDROCK, (current) => withBedrockProfileEnv(current, profileEnv), { signal: controller.signal });
		})
		.then(
			() => post({ type: "sign-in-done", loginId, ok: true }),
			(error: unknown) => {
				const message = String((error as Error)?.message ?? error);
				const cancelled = controller.signal.aborted || message === "Login cancelled";
				post({ type: "sign-in-done", loginId, ok: false, cancelled, error: cancelled ? undefined : message });
			},
		)
		.finally(() => {
			for (const entry of waiting.values()) entry.reject(new Error("Login cancelled"));
			waiting.clear();
		});

	return {
		answer(promptId, value, cancel, env) {
			const entry = waiting.get(promptId);
			if (!entry) return;
			if (cancel || value === undefined) entry.reject(new Error("Login cancelled"));
			else entry.resolve(value, env);
		},
		cancel() {
			controller.abort();
		},
		done,
	};
}
