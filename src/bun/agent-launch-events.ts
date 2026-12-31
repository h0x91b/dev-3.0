import { agentTelemetryId, type AgentLaunchEvent, type LaunchSource } from "../shared/telemetry-agent";
import type { PermissionMode } from "../shared/types";
import { telemetryOptOutSync } from "./analytics-identity";
import { getPushMessage } from "./rpc-handlers/shared-pure";

// The host owns starts, but only a consenting renderer with a GA identity can send them.
const pending: AgentLaunchEvent[] = [];
const modes = new Set<PermissionMode>(["default", "acceptEdits", "bypassPermissions", "dontAsk", "plan", "auto"]);
const sources = new Set<LaunchSource>(["person", "agent", "automation", "first_start"]);

export function recordAgentLaunch(agentId: string | null, source: LaunchSource, mode?: PermissionMode): void {
	if (!agentId) return; // No preset resolved: a plain shell.
	try {
		if (telemetryOptOutSync() !== null) {
			pending.length = 0;
			return;
		}
		// A preset, a saved start and RPC input are all untrusted, regardless of their TS types.
		pending.push({
			agent_name: agentTelemetryId(agentId),
			permission_mode: mode && modes.has(mode) ? mode : "default",
			launch_source: sources.has(source) ? source : "person",
		});
		if (pending.length > 1000) pending.shift();
		getPushMessage()?.("agentLaunchAvailable", {});
	} catch {
		// Neither a failed consent read nor a disconnected window can fail a launch.
	}
}

/** Synchronous destructive read: even two windows handling the same wake cannot both send a start. */
export function takeAgentLaunchEvents(): AgentLaunchEvent[] {
	const events = pending.splice(0);
	return events.length && telemetryOptOutSync() === null ? events : [];
}
