import { HARNESS_SLOT_KINDS, extensionItemId, extensionViewId, type ExtensionManifest, type ExtensionTrustReason, type ExtensionsOverview, type InstalledExtension } from "./extensions";
import type { ExtensionFailureEvent } from "./extension-failures";
import { OWN_AGENT_FULL_NAME } from "./own-agent-name";

/**
 * What `dev3 extension status` and `dev3 extension dev` report: the extension on disk joined with what
 * windows said about that exact code. Pure, shared by the app and the CLI.
 *
 * - `running`: its plugin started in a window. `waiting`: it loaded, and starts once a service it injects exists.
 * - `failed`: the last thing a window reported about this code is a failure; `failure.unloaded` tells a dead extension from a live one.
 * - `not-loaded`: no window has reported on this code. `agent-only`: it has no UI bundle, so no window ever will.
 * - `off`: every extension is off (the switch, or `DEV3_EXTENSIONS=off`). The rest mirror `ExtensionStatus`.
 */
export type ExtensionRunState = "running" | "waiting" | "failed" | "not-loaded" | "agent-only" | "off" | "disabled" | "untrusted" | "incompatible" | "invalid";

/** `pending` may still become `ok` or `problem` by itself; `inactive` stays as it is until the user changes a setting. */
export type ExtensionVerdict = "ok" | "problem" | "pending" | "inactive";

/** What windows reported about one version of an extension's code. In memory only. */
export interface ExtensionRun {
	codeHash: string;
	state: "waiting" | "running" | null;
	failure: ExtensionFailureEvent | null;
	/** Item ids that rendered without throwing. */
	rendered: string[];
}

export interface ExtensionStatusEntry {
	id: string;
	name: string | null;
	version: string | null;
	state: ExtensionRunState;
	verdict: ExtensionVerdict;
	codeHash: string | null;
	/** Why it is invalid or incompatible. */
	problem?: string;
	trustReason?: ExtensionTrustReason;
	failure?: ExtensionFailureEvent;
	/** Registered ids of its visual items that a window has rendered, and those none has. Palette commands render nothing. */
	rendered: string[];
	notRendered: string[];
	/** A window ran other code of this extension and none has loaded what is on disk: the window needs a reload. */
	staleWindow?: true;
}

export interface ExtensionStatusReport {
	enabled: boolean;
	lockedBy: ExtensionsOverview["lockedBy"];
	apiVersion: string;
	extensions: ExtensionStatusEntry[];
}

const VERDICTS: Readonly<Record<ExtensionRunState, ExtensionVerdict>> = {
	running: "ok",
	"agent-only": "ok",
	waiting: "pending",
	"not-loaded": "pending",
	failed: "problem",
	invalid: "problem",
	incompatible: "problem",
	untrusted: "problem",
	disabled: "inactive",
	off: "inactive",
};

/** The registered ids of everything an extension draws; palette commands are not drawn. */
export function visualItemIds(manifest: ExtensionManifest): string[] {
	return [
		...manifest.contributes.boardViews.map((view) => extensionViewId(manifest.id, view.id)),
		...HARNESS_SLOT_KINDS.flatMap((kind) => (manifest.contributes[kind] ?? []).map((item) => extensionItemId(manifest.id, item.id))),
	];
}

function runState(ext: InstalledExtension, run: ExtensionRun | undefined, enabled: boolean): ExtensionRunState {
	if (ext.status !== "active") return ext.status;
	if (!enabled) return "off";
	if (!ext.manifest?.main) return "agent-only";
	if (run?.failure) return "failed";
	return run?.state ?? "not-loaded";
}

export function extensionStatusEntry(ext: InstalledExtension, runs: readonly ExtensionRun[], enabled: boolean): ExtensionStatusEntry {
	const run = runs.find((candidate) => candidate.codeHash === ext.codeHash);
	const state = runState(ext, run, enabled);
	const visual = ext.manifest ? visualItemIds(ext.manifest) : [];
	const rendered = visual.filter((id) => run?.rendered.includes(id));
	return {
		id: ext.id,
		name: ext.manifest?.name ?? null,
		version: ext.manifest?.version ?? null,
		state,
		verdict: VERDICTS[state],
		codeHash: ext.codeHash ?? null,
		...(ext.problem ? { problem: ext.problem } : {}),
		...(ext.trustReason ? { trustReason: ext.trustReason } : {}),
		...(state === "failed" && run?.failure ? { failure: run.failure } : {}),
		rendered,
		notRendered: visual.filter((id) => !rendered.includes(id)),
		...(state === "not-loaded" && runs.length > 0 ? { staleWindow: true as const } : {}),
	};
}

export function extensionStatusReport(overview: ExtensionsOverview, runsOf: (id: string) => readonly ExtensionRun[]): ExtensionStatusReport {
	return {
		enabled: overview.enabled,
		lockedBy: overview.lockedBy,
		apiVersion: overview.apiVersion,
		extensions: overview.extensions.map((ext) => extensionStatusEntry(ext, runsOf(ext.id), overview.enabled)),
	};
}

/** The one-line reason behind an entry that is not running. */
export function describeExtensionState(entry: ExtensionStatusEntry): string {
	switch (entry.state) {
		case "running":
			return entry.notRendered.length > 0 ? `running; not shown yet: ${entry.notRendered.join(", ")}` : "running";
		case "waiting":
			return "loaded; its plugin starts once a board is open";
		case "not-loaded":
			return entry.staleWindow ? "a window still runs an older version of it; reload the window" : "no window has loaded it yet";
		case "agent-only":
			return `agent part only; turns of ${OWN_AGENT_FULL_NAME.en}, load it, no window does`;
		case "failed":
			return `${entry.failure!.kind} failure${entry.failure!.itemId ? ` in ${entry.failure!.itemId}` : ""}: ${entry.failure!.message}`;
		case "untrusted":
			return `${entry.trustReason ?? "untrusted"}; the user reviews it in Settings → Extensions`;
		case "disabled":
			return "switched off in Settings → Extensions";
		case "off":
			return "all extensions are off";
		default:
			return entry.problem ?? entry.state;
	}
}
