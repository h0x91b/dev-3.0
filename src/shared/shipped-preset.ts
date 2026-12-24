import type { AgentConfiguration } from "./types/coding-agents";

/** Shipped on the Claude Plan presets until 2026-07-19 and dropped without a version bump, so old installs still store it. */
const RETIRED_PLAN_ARGS = JSON.stringify(["--allow-dangerously-skip-permissions"]);

function comparable(config: AgentConfiguration): string {
	const fields = Object.entries(config).filter(([key, value]) => {
		if (key === "version" || value === undefined || value === null || value === "" || value === false) return false;
		if (key === "additionalArgs" && config.permissionMode === "plan" && JSON.stringify(value) === RETIRED_PLAN_ARGS) return false;
		return typeof value !== "object" || Object.keys(value).length > 0;
	});
	return JSON.stringify(fields.map(([key, value]) => [
		key,
		typeof value === "object" && !Array.isArray(value) ? Object.entries(value).sort(([a], [b]) => a.localeCompare(b)) : value,
	]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}

/** True when a stored preset still is what dev3 shipped, so replacing or hiding it loses no edit of the user's. */
export function isUneditedPreset(stored: AgentConfiguration, shipped: AgentConfiguration): boolean {
	return comparable(stored) === comparable(shipped);
}
