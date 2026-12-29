import { Fragment, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatExtension } from "../../../shared/chat-extension";
import { useExtensionInstall } from "../../components/global-settings/useExtensionInstall";
import { ReplyFilesContext } from "../../components/pr-review/reply-files";
import { TaskRefScopeContext } from "../../components/TaskRefText";
import { SettingsRefLink } from "../../components/SettingsRefLink";
import { useT } from "../../i18n";
import { getPluginsSnapshot, subscribePlugins, syncPlugins } from "../../plugins/runtime";
import { api } from "../../rpc";
import { isRemote } from "../../utils/platform";
import { HarnessIcon } from "../HarnessIcon";

/** Whole and wrapping after a slash: the reader decides on it, so its end is never cut. */
function FolderPath({ path }: { path: string }) {
	return (
		<span className="dev3-extension-path streamer-private" translate="no">
			{path.split("/").map((part, index) => <Fragment key={index}>{index > 0 && <>/<wbr /></>}{part}</Fragment>)}
		</span>
	);
}

/**
 * `<extension path>` in a reply: a folder an agent names, and one button that opens dev3's own consent dialog for it.
 * Only the path is the agent's. What the folder is comes from the host, read again on every click; the install is the
 * one Settings uses. Phrasing elements only, so it is valid wherever an agent puts it.
 */
export function ExtensionCard({ path }: { path: string }) {
	const t = useT();
	const files = useContext(ReplyFilesContext);
	const remote = isRemote();
	const [found, setFound] = useState<ChatExtension | "failed" | null>(null);
	const latest = useRef(0);
	const { overview } = useSyncExternalStore(subscribePlugins, getPluginsSnapshot);
	const scope = useContext(TaskRefScopeContext);
	const origin = useMemo(() => ({ taskId: scope.taskId }), [scope.taskId]);
	const projectId = files?.projectId;
	const taskId = files?.taskId;

	const check = useCallback(async (): Promise<ChatExtension | null> => {
		if (remote || !projectId || !taskId) return null;
		const mine = ++latest.current;
		const answer = await api.request.checkHarnessExtension({ projectId, taskId, path }).catch(() => null);
		if (mine === latest.current) setFound(answer ?? "failed");
		return answer;
	}, [remote, projectId, taskId, path]);
	const card = useRef<HTMLSpanElement>(null);
	// An install swaps the button for a link: a keyboard user stays on the card, not at the top of the page.
	const onSettled = useCallback(async () => {
		await syncPlugins();
		await check();
		requestAnimationFrame(() => document.activeElement === document.body && card.current?.focus({ preventScroll: true }));
	}, [check]);
	const { start, busy, dialog } = useExtensionInstall({ origin, onSettled });
	// Again after any change to the installed extensions, from here or from Settings, and when the window comes back.
	useEffect(() => {
		void check();
		const onFocus = () => void check();
		window.addEventListener("focus", onFocus);
		return () => {
			latest.current++;
			window.removeEventListener("focus", onFocus);
		};
	}, [check, overview]);

	const review = async () => {
		const now = await check();
		if (now?.state === "offered") await start({ inspect: async () => now.inspection, alwaysAsk: true });
	};

	const known = found !== null && found !== "failed" ? found : null;
	const inspection = known?.state === "offered" || known?.state === "installed" ? known.inspection : null;
	const folder = inspection?.sourcePath ?? (known?.state === "unusable" && known.reason === "invalid" ? known.folder : undefined) ?? path;
	const settings = <SettingsRefLink name="extensions-installed" />;
	let note: ReactNode;
	let action: ReactNode = null;
	if (remote) note = t("extensionCard.desktopOnly");
	else if (found === "failed") note = t("extensionCard.failed");
	else if (!known) note = t("extensionCard.reading");
	else if (known.state === "foreign") note = t("extensionCard.foreign");
	else if (known.state === "unusable") note = known.reason === "invalid" ? t("extensions.inspectFailed", { error: known.problem }) : t(known.reason === "missing" ? "extensionCard.missing" : "extensionCard.badPath");
	else if (known.state === "installed") {
		note = t(known.off ? "extensionCard.installedOff" : "extensionCard.installed");
		action = settings;
	} else {
		note = known.replaces === undefined ? t("extensionCard.offer") : known.replaces ? t("extensionCard.update", { version: known.replaces }) : t("extensionCard.updateUnknown");
		action = (
			<button type="button" aria-disabled={busy} onClick={() => !busy && void review()} data-testid="extension-card-review">
				{t(known.replaces === undefined ? "extensionCard.review" : "extensionCard.reviewUpdate")}
			</button>
		);
	}
	return (
		<span ref={card} tabIndex={-1} className="dev3-extension" role="group" aria-label={t("extensionCard.label")} data-testid="extension-card" data-state={remote ? "remote" : (known?.state ?? found ?? "reading")}>
			<HarnessIcon name="puzzle" className="dev3-extension-icon" />
			<span className="dev3-extension-about">
				<span className="dev3-extension-kind">{t("extensionCard.label")}</span>
				{inspection && (
					<span className="dev3-extension-name">
						{inspection.manifest.name} <span className="dev3-extension-by">{t("extensions.byPublisher", { publisher: inspection.manifest.publisher, version: inspection.manifest.version })}</span>
					</span>
				)}
				<FolderPath path={folder} />
				<span role="status" className="dev3-extension-note">{note}</span>
			</span>
			{action && <span className="dev3-extension-action">{action}</span>}
			{dialog}
		</span>
	);
}
