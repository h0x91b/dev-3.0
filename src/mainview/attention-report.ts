import { analyticsVersion } from "./analytics";
import posthog from "./posthog";
import { api } from "./rpc";
import { telemetryEnabled } from "./telemetry";

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** Sends the finished days the host counted. Without a PostHog client the host keeps them for a window that has one. */
export async function sendAttentionReport(buildChannel: string | undefined): Promise<void> {
	if (!telemetryEnabled() || !posthog.get_distinct_id()) return;
	const events = await api.request.takeAttentionEvents();
	for (const { name, at, appVersion, properties } of events) {
		// Asked again: the toggle may have moved while the host answered.
		if (!telemetryEnabled()) return;
		posthog.capture(name, { ...properties, app_version: analyticsVersion(appVersion, buildChannel) }, { timestamp: new Date(at) });
	}
}

/** At launch and then hourly: an app left open for weeks reports each day too. */
export function startAttentionReports(buildChannel: string | undefined): void {
	const send = () => void sendAttentionReport(buildChannel).catch(() => {});
	send();
	setInterval(send, CHECK_INTERVAL_MS);
}
