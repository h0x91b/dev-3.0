/**
 * Whether dev3 Agent is on: in every build, unless the user turned it off. `GlobalSettings.experimentalOwnHarness` keeps
 * only the choice; the default is never written. See `decisions/2026/12/27/dev3-agent-on-in-every-build.md`.
 */
export function ownHarnessOn(settings: { experimentalOwnHarness?: unknown }): boolean {
	return settings.experimentalOwnHarness !== false;
}
