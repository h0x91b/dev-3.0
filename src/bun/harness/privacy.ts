/**
 * Everything that keeps the embedded pi from talking to anyone but the model endpoint.
 * AGENTS.md (Telemetry): dev3 chooses no egress for the harness, so pi's own reporting,
 * version checks and remote model catalog are forced off for every account worker.
 * `harness-privacy.test.ts` fails when any of these is dropped.
 */

/** Set on every harness worker's env, over whatever the user's shell exported. */
export const PI_PRIVACY_ENV: Readonly<Record<string, string>> = Object.freeze({
	// pi < 1.7 reported installs unless this was 0; 1.7.0 removed the reporting. Kept so a pi
	// downgrade or a revived reporter cannot silently turn it back on.
	PI_TELEMETRY: "0",
	// No startup network: package updates, the remote model catalog, release checks.
	PI_OFFLINE: "1",
	PI_SKIP_VERSION_CHECK: "1",
});

/** Applied over the account's own pi settings on every turn, for the same reason as above. */
export const PI_PRIVACY_SETTINGS: Readonly<Record<string, unknown>> = Object.freeze({
	enableInstallTelemetry: false,
});

// Variables pi (pi-ai's env-api-keys) or a cloud SDK reads as a provider credential: by shape, so a new provider's key is caught too.
const CREDENTIAL_ENV = [
	/(?:_API_KEY|_TOKEN|_SECRET|_SECRET_KEY|_ACCESS_KEY|_ACCESS_KEY_ID|_SECRET_ACCESS_KEY)(?:_ENV)?$/,
	/_TOKEN_FILE(?:_ENV)?$/,
	/_CREDENTIALS(?:_[A-Z_]+)?$/,
	/^(?:AWS|ANTHROPIC|GOOGLE_CLOUD|GCLOUD|AZURE)_/,
	// The user's own pi configuration: the scoped account dir is the only one a turn may see.
	/^PI_/,
];

/** A scoped QA board or a test run: not even a turn's own commands get the user's shell credentials back. */
export function isolatesUserCredentials(env: NodeJS.ProcessEnv): boolean {
	const scope = env.DEV3_QA_SCOPE?.trim();
	return (!!scope && scope !== "0") || !!env.VITEST;
}

/** `env` without anything that could sign a request in as the user. */
export function withoutUserCredentials(env: Record<string, string>): Record<string, string> {
	return Object.fromEntries(Object.entries(env).filter(([key]) => !CREDENTIAL_ENV.some((pattern) => pattern.test(key.toUpperCase()))));
}
