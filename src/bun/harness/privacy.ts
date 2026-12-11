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
