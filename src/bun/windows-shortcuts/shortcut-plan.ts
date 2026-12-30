/**
 * Decides which Windows shortcuts to write, with no filesystem and no Win32 in
 * sight, so the rules are exercised on the machines we develop on. The
 * PowerShell side lives in `powershell-surface.ts`, same split as
 * `windows-icons/`.
 *
 * Why the app does this at all: a user who unpacked the zip has no other way to
 * start dev3 after a reboot, and the updater moves such an app elsewhere. See
 * `decisions/2026/08/14/windows-app-owns-its-shortcuts.md`; the names and the
 * installer's part are in `decisions/2026/12/29/windows-one-file-installer.md`.
 */

export type ShortcutSlot = "desktop" | "startMenu";

/** One `.lnk` we may write, plus what is at that path right now. */
export interface ShortcutSite {
	slot: ShortcutSlot;
	path: string;
	/** Target of the existing `.lnk`, or `null` when there is no file there. */
	existingTarget: string | null;
	/** The `.lnk` dev3 wrote in the same folder under its former name. */
	former: { path: string; target: string | null };
}

/** What we wrote last time, persisted between runs. */
export interface ShortcutRecord {
	path: string;
	target: string;
}

export type ShortcutState = Partial<Record<ShortcutSlot, ShortcutRecord>>;

/** `rename`: write `path`, then delete the former shortcut. `adopt`: only record what is there. */
export type ShortcutActionKind = "create" | "repair" | "rename" | "adopt" | "skip";

export interface ShortcutAction {
	slot: ShortcutSlot;
	path: string;
	kind: ShortcutActionKind;
	/** Logged verbatim — a skipped shortcut must say which rule skipped it. */
	reason: string;
}

export interface ShortcutPlanInput {
	sites: ShortcutSite[];
	/** Absolute path of the `launcher.exe` every shortcut must point at. */
	launcherPath: string;
	state: ShortcutState;
	/** App identifier (`dev3.electrobun.dev`), a segment of the managed install path. */
	identifier: string;
}

const SEPARATOR = String.fromCharCode(92);

function normalizePath(value: string): string {
	return value.trim().split("/").join(SEPARATOR).replace(/\\+$/, "").toLowerCase();
}

function samePath(a: string, b: string): boolean {
	return normalizePath(a) === normalizePath(b);
}

/**
 * A `.lnk` is ours to rewrite only when it points at a `launcher.exe` inside our
 * identifier's install tree, or at exactly the target we recorded writing. Any
 * other shortcut wearing the same file name belongs to somebody else.
 */
function isOurs(target: string, identifier: string, record: ShortcutRecord | undefined): boolean {
	const segments = normalizePath(target).split(SEPARATOR);
	if (segments[segments.length - 1] !== "launcher.exe") return false;
	if (segments.includes(identifier.toLowerCase())) return true;
	return record !== undefined && samePath(target, record.target);
}

/**
 * The rules, in order. Deleting a shortcut we created is a decision the user
 * made: it is recorded and never undone, which is what keeps this from being an
 * app that re-plants an icon on every launch.
 */
export function planShortcuts(input: ShortcutPlanInput): ShortcutAction[] {
	return input.sites.map((site): ShortcutAction => {
		const record = input.state[site.slot];
		const opensUs = (target: string) => samePath(target, input.launcherPath) || isOurs(target, input.identifier, record);

		if (site.former.target !== null && opensUs(site.former.target)) {
			if (site.existingTarget === null || opensUs(site.existingTarget)) {
				return { slot: site.slot, path: site.path, kind: "rename", reason: `replaces ${site.former.path}` };
			}
			// The new name belongs to somebody else, so ours keeps the former one, and keeps working.
			if (samePath(site.former.target, input.launcherPath)) {
				return { slot: site.slot, path: site.former.path, kind: "skip", reason: `an unrelated shortcut holds ${site.path}` };
			}
			return { slot: site.slot, path: site.former.path, kind: "repair", reason: `shortcut pointed at ${site.former.target}` };
		}

		if (site.existingTarget === null) {
			if (record && (samePath(record.path, site.path) || samePath(record.path, site.former.path))) {
				return { slot: site.slot, path: site.path, kind: "skip", reason: "we created this shortcut and the user removed or changed it" };
			}
			return { slot: site.slot, path: site.path, kind: "create", reason: "no shortcut exists yet" };
		}

		if (samePath(site.existingTarget, input.launcherPath)) {
			const known = record && samePath(record.path, site.path) && samePath(record.target, input.launcherPath);
			// The installer wrote it. Without a record its removal would look like a first start.
			if (!known) return { slot: site.slot, path: site.path, kind: "adopt", reason: "shortcut already points at this app" };
			return { slot: site.slot, path: site.path, kind: "skip", reason: "shortcut already points at this app" };
		}

		if (isOurs(site.existingTarget, input.identifier, record)) {
			return { slot: site.slot, path: site.path, kind: "repair", reason: `shortcut pointed at ${site.existingTarget}` };
		}

		return { slot: site.slot, path: site.path, kind: "skip", reason: `an unrelated shortcut points at ${site.existingTarget}` };
	});
}
