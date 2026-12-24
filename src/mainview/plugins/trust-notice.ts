import type { ExtensionsOverview } from "../../shared/extensions";
import type { TFunction } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";
import { toast } from "../toast";
import { isRemote } from "../utils/platform";

const SEEN_KEY = "dev3-extension-trust-notices";
const MAX_SEEN = 200;

/**
 * One key per thing worth telling: an extension that lost its trust because dev3 now checks code
 * (`unverified`), or one whose code changed since consent (`changed`, keyed by that code). A folder
 * dev3 never trusted is not news — its Settings row says so — and neither is one the user had switched off.
 */
export function trustNoticeKeys(overview: ExtensionsOverview): { key: string; name: string }[] {
	return overview.extensions.flatMap((ext) => {
		if (ext.status !== "untrusted" || !ext.manifest || ext.disabled) return [];
		if (ext.trustReason === "unverified") return [{ key: `${ext.id}:unverified`, name: ext.manifest.name }];
		if (ext.trustReason === "changed") return [{ key: `${ext.id}:changed:${ext.codeHash ?? ""}`, name: ext.manifest.name }];
		return [];
	});
}

function readSeen(): string[] {
	try {
		const raw: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
		return Array.isArray(raw) ? raw.filter((key): key is string => typeof key === "string") : [];
	} catch {
		return [];
	}
}

/**
 * Says once, by name, which extensions stopped running until the user reviews them, with a way to
 * Settings → Extensions. Desktop only, like install and trust: a remote session cannot review.
 */
export function showExtensionTrustNotice(overview: ExtensionsOverview, t: TFunction): void {
	if (isRemote()) return;
	const seen = readSeen();
	const fresh = trustNoticeKeys(overview).filter((entry) => !seen.includes(entry.key));
	if (fresh.length === 0) return;
	try {
		localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, ...fresh.map((entry) => entry.key)].slice(-MAX_SEEN)));
	} catch {
		// Storage full or blocked: the notice may come back next launch, which beats never showing it.
	}
	const names = [...new Set(fresh.map((entry) => entry.name))];
	toast.warning(t.plural("extensions.trustNotice", names.length, { names: names.join(", ") }), {
		background: true,
		source: "settings",
		durationMs: Infinity,
		actions: [{
			label: t("extensions.trustNoticeAction"),
			emphasis: true,
			onClick: () => window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: "extensions" })),
		}],
	});
}

export function resetTrustNoticeForTests(): void {
	localStorage.removeItem(SEEN_KEY);
}
