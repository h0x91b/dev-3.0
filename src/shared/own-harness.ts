import { BUILD_CHANNEL } from "./build-info.generated";

/**
 * Whether dev3 Agent is on: the user's stored choice, else on for Canary builds and off for every other one.
 * `GlobalSettings.experimentalOwnHarness` keeps only the choice, so the Canary default never reaches the shared file.
 * See `decisions/2026/12/22/canary-dev3-agent-default.md`.
 */
export function ownHarnessOn(settings: { experimentalOwnHarness?: unknown }, channel: string = BUILD_CHANNEL): boolean {
	const choice = settings.experimentalOwnHarness;
	return typeof choice === "boolean" ? choice : channel === "canary";
}
