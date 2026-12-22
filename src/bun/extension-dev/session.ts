import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EXTENSION_MAIN_FILE, extensionItemId, extensionViewId, type ExtensionInspection, type InstalledExtension } from "../../shared/extensions";
import type { ExtensionDevEvent, ExtensionDevOutcome } from "../../shared/extension-dev";
import type { ExtensionFailureEvent } from "../../shared/extension-failures";
import { extensionStatusEntry, extensionStatusReport, visualItemIds, type ExtensionStatusEntry, type ExtensionStatusReport } from "../../shared/extension-status";
import { forgetExtensionFailures } from "../extension-failures";
import { forgetExtensionRuns, getExtensionRuns } from "../extension-runs";
import { getExtensionsOverview, inspectExtensionFolder, installExtensionFromFolder, removeExtension } from "../extensions";
import { ReloadTracker } from "./reload-tracker";

export interface ExtensionDevSessionDeps {
	/** The author's folder. Read, never written. */
	source: string;
	emit(event: ExtensionDevEvent): void;
	/** Browser windows connected now. */
	windows(): number;
	/** Makes every open window load the new version. */
	reload(): void;
	/** Names the place of a syntax error, which a browser's own message leaves out. */
	locateSyntaxError(source: string): string | null;
	now?(): number;
}

type SourceRead = { ok: true; inspection: ExtensionInspection } | { ok: false; error: string };

/**
 * One `dev3 extension dev` run: copies the author's folder into the disposable store whenever it changes, and
 * reports each version once. `installExtensionFromFolder` pins every named file exactly as Settings does.
 */
export class ExtensionDevSession {
	private readonly tracker = new ReloadTracker();
	private revision = 0;
	private installed: InstalledExtension | null = null;
	private seen: string | null = null;
	private unstable: string | null = null;
	private toldWaiting = false;
	private timedOut = false;

	constructor(private readonly deps: ExtensionDevSessionDeps) {}

	/** The board view a window should open on: the first one the extension declares. */
	get targetViewId(): string | null {
		const view = this.installed?.manifest?.contributes.boardViews[0];
		return this.installed && view ? extensionViewId(this.installed.id, view.id) : null;
	}

	/** It has only items a dev3 conversation draws, so that is the screen to open. */
	get drawsInConversation(): boolean {
		const manifest = this.installed?.manifest;
		return !!manifest && manifest.contributes.boardViews.length === 0 && visualItemIds(manifest).length > 0;
	}

	/** What draws by itself once the sample conversation is open; a panel waits for a click. */
	private get conversationItems(): string[] {
		const { manifest } = this.installed!;
		if (!manifest || !this.drawsInConversation) return [];
		const items = [...(manifest.contributes.harnessMarkdownBlocks ?? []), ...(manifest.contributes.harnessToolRenderers ?? [])];
		return items.map((item) => extensionItemId(manifest.id, item.id));
	}

	/** Reads the folder once and, if it is usable, installs it. Call it before the first window opens. */
	async start(): Promise<void> {
		await this.adopt(await this.readSource());
	}

	/** One poll: a changed folder is adopted once it has read the same twice, so a half-written save is not a version. */
	async tick(): Promise<void> {
		const source = await this.readSource();
		const key = keyOf(source);
		if (key !== this.seen) {
			if (this.unstable === key) await this.adopt(source);
			else this.unstable = key;
			return;
		}
		this.unstable = null;
		await this.observe();
	}

	/**
	 * What the CLI's `extension status` gets here. A file saved a moment ago is not what a window runs yet, so
	 * until this version's outcome is known nothing reads as running.
	 */
	async status(): Promise<ExtensionStatusReport> {
		const overview = await getExtensionsOverview();
		const report = extensionStatusReport(overview, getExtensionRuns);
		const source = await this.readSource();
		if (!source.ok) return { ...report, extensions: [invalidEntry(this.installed?.id ?? "(unreadable)", source.error)] };
		const { manifest, codeHash } = source.inspection;
		if (this.installed?.codeHash !== codeHash) {
			return { ...report, extensions: [{ ...extensionStatusEntry({ id: manifest.id, manifest, status: "active", codeHash }, [], true) }] };
		}
		const undecided = this.tracker.isPending || this.timedOut;
		return { ...report, extensions: report.extensions.map((entry) => (entry.verdict === "ok" && undecided ? { ...entry, verdict: "pending" as const } : entry)) };
	}

	private async readSource(): Promise<SourceRead> {
		try {
			return { ok: true, inspection: await inspectExtensionFolder(this.deps.source) };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	private async adopt(source: SourceRead): Promise<void> {
		if (this.tracker.isPending) {
			this.tracker.cancel();
			this.emitOutcome({ result: "superseded" });
		}
		this.seen = keyOf(source);
		this.unstable = null;
		this.timedOut = false;
		this.revision++;
		if (!source.ok) {
			this.emitOutcome({ result: "invalid", reason: source.error, codeHash: null });
			return;
		}
		const { inspection } = source;
		const { id } = inspection.manifest;
		if (this.installed && this.installed.id !== id) await this.forget(this.installed.id);
		try {
			this.installed = await installExtensionFromFolder(this.deps.source, true, inspection.codeHash);
		} catch {
			// Changed between the two reads: the next tick sees the newer version.
			this.seen = null;
			this.revision--;
			return;
		}
		forgetExtensionRuns(id);
		forgetExtensionFailures(id);
		if (this.installed.status === "incompatible") this.emitOutcome({ result: "incompatible", reason: this.installed.problem });
		else if (!this.installed.manifest?.main) this.emitOutcome({ result: "unsupported", reason: "it has only an agent part, which this command does not run" });
		else {
			this.tracker.begin(this.targetViewId, this.conversationItems);
			this.toldWaiting = false;
		}
		this.deps.reload();
	}

	private async forget(id: string): Promise<void> {
		await removeExtension(id);
		forgetExtensionRuns(id);
		forgetExtensionFailures(id);
	}

	private async observe(): Promise<void> {
		if (!this.installed || this.installed.status !== "active" || !this.installed.manifest?.main) return;
		const windows = this.deps.windows();
		if (this.tracker.isPending && windows === 0 && !this.toldWaiting) {
			this.toldWaiting = true;
			this.deps.emit({ event: "waiting", reason: "no window is open; open the URL above in a browser" });
		}
		const entry = extensionStatusEntry(this.installed, getExtensionRuns(this.installed.id), true);
		const verdict = this.tracker.observe({ entry, windows, now: this.deps.now?.() ?? Date.now() });
		if (!verdict) return;
		if (verdict.kind === "late-failure") {
			this.deps.emit({ event: "failure", revision: this.revision, extensionId: entry.id, failure: verdict.failure });
			return;
		}
		this.timedOut = verdict.result === "timeout";
		this.emitOutcome({
			result: verdict.result,
			reason: verdict.reason,
			failure: verdict.failure ? await this.withLocation(verdict.failure) : undefined,
			rendered: entry.rendered,
			notRendered: entry.notRendered,
		});
	}

	private async withLocation(failure: ExtensionFailureEvent): Promise<ExtensionFailureEvent> {
		if (failure.kind !== "load" || !this.installed) return failure;
		const source = await readFile(join(this.deps.source, EXTENSION_MAIN_FILE), "utf8").catch(() => null);
		const place = source === null ? null : this.deps.locateSyntaxError(source);
		return place ? { ...failure, message: `${failure.message} (${place})` } : failure;
	}

	private emitOutcome(outcome: Partial<ExtensionDevOutcome> & Pick<ExtensionDevOutcome, "result">): void {
		const { result, reason, failure, rendered, notRendered } = outcome;
		this.deps.emit({
			event: "outcome",
			revision: this.revision,
			result,
			extensionId: this.installed?.id ?? null,
			codeHash: outcome.codeHash === null ? null : (this.installed?.codeHash ?? null),
			...(reason ? { reason } : {}),
			...(failure ? { failure } : {}),
			...(rendered ? { rendered } : {}),
			...(notRendered ? { notRendered } : {}),
			...(this.installed?.manifest?.agent && result !== "superseded" && result !== "invalid" ? { agentNotRun: true as const } : {}),
		});
	}
}

const keyOf = (source: SourceRead): string => (source.ok ? source.inspection.codeHash : `error:${source.error}`);

function invalidEntry(id: string, problem: string): ExtensionStatusEntry {
	return extensionStatusEntry({ id, manifest: null, status: "invalid", problem }, [], true);
}
