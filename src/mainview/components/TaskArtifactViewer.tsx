import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LiveArtifact, SharedArtifact, Task, TaskStatus } from "../../shared/types";
import { isLiveViewerEntry, liveViewerEntry } from "../../shared/live-artifact";
import { heldBehindPrompt } from "../../shared/agent-prompt-delivery";
import { reviewCommentsForArtifact, type ReviewComment } from "../../shared/review";
import { unsentKey } from "../../shared/unsent-text";
import { unsentBox } from "../harness/unsent-box";
import { useAdoptions } from "../unsent-text";
import { ReviewAside } from "../review/ReviewAside";
import { useReviewDraft } from "../review/review-drafts";
import { useReviewSend } from "../review/useReviewSend";
import { useTaskReview } from "../review/useTaskReview";
import type { ArtifactCommentPick, ArtifactCommentPin } from "../utils/artifactCommentScript";
import { TERMINAL_STATUSES } from "../../shared/types";
import { artifactAtVersion, latestArtifactVersion } from "../../shared/artifact-versions";
import { api } from "../rpc";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import { PanelRightIcon, PopupIcon } from "./TaskIcons";
import { toast } from "../toast";
import { confirm } from "../confirm";
import { composeArtifactDocument } from "../utils/artifactDocument";
import type { ArtifactDraft } from "../utils/artifactBridge";
import { isMac, isRemote } from "../utils/platform";
import { PopupBlockedError, openLinkInNewTab } from "../file-open-browser";
import FindBar, { type FindBarHandle } from "./FindBar";
import ArtifactVersionPicker from "./ArtifactVersionPicker";
import ArtifactFrame, { type ArtifactFrameHandle } from "./ArtifactFrame";
import { registerOverlayLayer } from "../utils/overlay-layers";
import { artifactInputSeen, artifactViewerClosed, artifactViewerOpened } from "../artifact-activity";
import { useHoldUnsolicitedDialogs } from "../unsolicited-dialog-turn";
import { setArtifactThemeMode, useArtifactThemeMode } from "../artifact-theme-prefs";
import { assetFileName, downloadBase64, parseDataUrl } from "../utils/downloadBytes";

interface TaskArtifactViewerProps {
	artifacts: SharedArtifact[];
	initialIndex: number;
	/** The element to dock into, or null for the popup (see docstring). */
	dock?: HTMLElement | null;
	/** Docked but not on screen (its task left the route, or another dock tab is in front): stay mounted, show nothing. */
	offscreen?: boolean;
	/** Shown over a dev3 Agent chat: the popup takes the keyboard, and Escape inside the document counts as ours. */
	dev3Agent?: boolean;
	/** Moves the viewer between the popup and the side panel. Absent where there is no choice to make. */
	onMove?: () => void;
	onClose: () => void;
	/** Required: an artifact with no addressable task has nowhere to send. */
	taskId: string;
	/** Status of the owning task, when the host knows it. Terminal → no send channel. */
	taskStatus?: TaskStatus;
	/** The owning project; without it comments cannot be stored, so comment mode stays hidden. */
	projectId?: string;
	/** The live task record, when the host has it on screen — its `review` is what the pins are drawn from. */
	task?: Pick<Task, "id" | "review">;
	/** The task's Live Artifact, read fresh from the task record; shown as the last entry. */
	live?: LiveArtifact;
}

const ICON = "'JetBrainsMono Nerd Font Mono'";
const SEARCH_DEBOUNCE_MS = 150;

function currentTheme(): "dark" | "light" {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

interface ArtifactAsset {
	name: string;
	mime: string;
	dataUrl: string;
}

const EXT_BY_MIME: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/bmp": "bmp",
	"image/svg+xml": "svg",
};


/** Prefer the copied asset's original file name; otherwise derive one from alt + mime. */
function imageFileName(src: string, alt: string, mime: string, assets: ArtifactAsset[]): string {
	const known = assets.find((asset) => asset.dataUrl === src);
	if (known?.name) return known.name.split("/").pop() || known.name;
	const ext = EXT_BY_MIME[mime] || "png";
	const base = (alt || "image").trim().replace(/[^\w.-]+/g, "_").slice(0, 60) || "image";
	return /\.[a-z0-9]+$/i.test(base) ? base : `${base}.${ext}`;
}

/**
 * One viewer for artifacts an agent surfaced via `dev3 show-artifact`, in two
 * intentional presentations — same chrome, same document, same channel:
 *
 *  - **Docked panel** (a terminal agent's default). The viewer is the task dock's built-in artifact
 *    panel (`task-panels/artifact-panel.tsx`), which hands it `dock`; it portals
 *    into it and renders in flow, beside the task terminal, at the
 *    width the dock owns.
 *  - **Popup** (a dev3 Agent task's default, `openArtifactsInPopup`, and wherever no dock exists — the
 *    archived-task modal, a toast for a task that is not on screen, narrow
 *    viewports). The lightbox `TaskImageViewer` uses: a centred card
 *    over a scrim, ~90% of the viewport, portalled to `body`.
 *  - **Offscreen** (`offscreen`). A docked panel whose task is not on screen
 *    (route left, inline diff, immersive) or behind another tab. Kept in its
 *    hidden dock when it has one, else inside a `hidden` wrapper rather than falling back to the popup,
 *    which used to drop a centred artifact over an unrelated board on every task
 *    switch. Still mounted, so returning to the task brings back the document,
 *    the version pick and an unsent draft; it owns no keys while hidden.
 *
 * A modal presentation owns the keyboard: the popup, and either presentation in
 * fullscreen, unwind Escape through the overlay-layer stack (search →
 * fullscreen → close) and take ⌘F unconditionally. The docked panel is not
 * modal — the terminal beside it is live — so there its keys are gated on focus
 * sitting inside the panel.
 *
 * <html data-artifact-viewer="open"> hides the ghostty WebGL terminal behind the
 * viewer (index.css): in WKWebView that canvas is promoted to a hardware overlay
 * plane painting ABOVE any DOM scrim. It is set whenever the viewer covers the
 * terminal — never for the docked panel, where the terminal is legitimately
 * visible beside it.
 */
/** The form of a report the user has begun to fill in, by artifact. */
const forms = unsentBox<{ version: number; draft: ArtifactDraft }>("artifact-form", ({ draft }) => draft.fields.map((field) => field.value ?? "").filter(Boolean).join("\n"), undefined, () => true);

/** Tests only. */
export function _resetArtifactForms(): void {
	forms.clear();
}

export default function TaskArtifactViewer({ artifacts: sharedArtifacts, initialIndex, dock = null, offscreen = false, dev3Agent = false, onMove, onClose, taskId, taskStatus, projectId, task, live }: TaskArtifactViewerProps) {
	const t = useT();
	// Keyed on what changes the document, not on the record's identity: every task
	// update hands over a fresh `live` object, and re-composing on each one would
	// reload the page (and wipe what the user is typing) for nothing.
	const liveKey = live ? `${live.pageRev}\u0000${live.page.storedPath}\u0000${live.page.title}` : "";
	const liveRef = useRef(live);
	liveRef.current = live;
	const liveEntry = useMemo(() => (liveRef.current ? liveViewerEntry(taskId, liveRef.current) : null), [taskId, liveKey]);
	const artifacts = useMemo(() => (liveEntry ? [...sharedArtifacts, liveEntry] : sharedArtifacts), [sharedArtifacts, liveEntry]);
	const artifactCountRef = useRef(artifacts.length);
	artifactCountRef.current = artifacts.length;
	const [index, setIndex] = useState(() => Math.max(0, Math.min(artifacts.length - 1, initialIndex)));
	const [srcDoc, setSrcDoc] = useState<string | null>(null);
	const [error, setError] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	// Modal = covers the task and owns the keyboard. Docked-and-not-fullscreen is
	// the one presentation that does not — nor is a hidden one, which must own no
	// key, no overlay layer and no terminal blanking while it waits.
	const modal = !offscreen && (!dock || fullscreen);
	const [downloading, setDownloading] = useState(false);
	const [downloadKind, setDownloadKind] = useState<"html" | "zip" | null>(null);
	// Light until the user picks; the pick (Light / Follow dev3 / Dark) is shared and persisted.
	const themeMode = useArtifactThemeMode();
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	// null = nothing searched yet (empty query) — the counter stays hidden.
	const [matches, setMatches] = useState<number | null>(null);
	const [activeIndex, setActiveIndex] = useState(-1);
	const frameRef = useRef<ArtifactFrameHandle>(null);
	const viewerRef = useRef<HTMLElement>(null);
	const assetsRef = useRef<ArtifactAsset[]>([]);
	const searchBarRef = useRef<FindBarHandle | null>(null);
	const searchToggleRef = useRef<HTMLButtonElement>(null);
	// Guards against out-of-order replies from the document while typing fast.
	const searchTokenRef = useRef(0);
	const group = artifacts[index];

	// Comment mode: pick an element inside the frame, comment on it beside the
	// frame. The comments live on the task record like the diff viewer's, so the
	// agent's `dev3 review` sees both.
	const reviewTask = useMemo<Pick<Task, "id" | "review">>(() => task ?? { id: taskId }, [task, taskId]);
	const review = useTaskReview(reviewTask, projectId ?? "");
	const canComment = Boolean(projectId) && !(taskStatus && TERMINAL_STATUSES.includes(taskStatus));
	const [commentMode, setCommentMode] = useState(false);
	const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
	const [unmatchedIds, setUnmatchedIds] = useState<string[]>([]);
	const send = useReviewSend(taskId, projectId, review);
	const artifactComments = useMemo(
		() => (group ? reviewCommentsForArtifact(review.comments, group.id) : []),
		[group, review.comments],
	);
	// Keyed by artifact id rather than reset in an effect: an artifact the user
	// just opened has no pick, so it renders its newest version on the first
	// frame instead of flashing the previous artifact's version.
	const [pick, setPick] = useState<{ id: string; version: number } | null>(null);
	const selectedVersion = group && pick?.id === group.id ? pick.version : group ? latestArtifactVersion(group) : 1;
	const commentDraft = useReviewDraft<ArtifactCommentPick>(canComment ? taskId : undefined, group ? `artifact:${group.id}:${selectedVersion}` : null);
	const pendingPick = commentDraft.place;
	const { open: openPick, close: dropPick } = commentDraft;
	// An unfinished comment is shown again with its artifact.
	useEffect(() => {
		if (commentDraft.body) setCommentMode(true);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [group?.id, selectedVersion, commentDraft.revision]);
	// Memoized: an older version is a projected record, and a fresh object every
	// render would re-fetch its content forever.
	const current = useMemo(
		() => (group ? artifactAtVersion(group, selectedVersion) : undefined),
		[group, selectedVersion],
	);

	// Tell the heartbeat this window is showing an artifact, so a freeze that
	// happens here is distinguishable from an unrelated one. Presence only — the
	// document, its task and its title stay in this component.
	useEffect(() => {
		artifactViewerOpened();
		return artifactViewerClosed;
	}, []);

	// Keyed on the array identity, not its length: a republish hands over a fresh
	// list of the same size whose last row is the artifact that was just published,
	// and the viewer has to land on it rather than sit on whatever index it held.
	useEffect(() => {
		setPick(null);
		setIndex(Math.max(0, Math.min(artifactCountRef.current - 1, initialIndex)));
	}, [sharedArtifacts, initialIndex]);

	const isLive = isLiveViewerEntry(group);
	const isLiveRef = useRef(isLive);
	isLiveRef.current = isLive;
	const taskFinished = Boolean(taskStatus && TERMINAL_STATUSES.includes(taskStatus));
	// Make live was pressed before the task record carried the new page: land on it once it does.
	const [jumpToLive, setJumpToLive] = useState(false);
	useEffect(() => {
		if (!jumpToLive || !liveEntry) return;
		setJumpToLive(false);
		setPick(null);
		setIndex(artifacts.length - 1);
	}, [jumpToLive, liveEntry, artifacts.length]);

	// What the user typed into a version's form and never sent. Held here rather
	// than in the artifact because the frame is opaque-origin — every storage API
	// inside it throws — and because it has to outlive the document it came from.
	// On disk too, so a restart brings it back.
	const formKey = group ? unsentKey(taskId, "artifact-form", group.id) : "";
	useAdoptions(formKey);
	const [, redrawForm] = useState(0);
	const [draftDismissed, setDraftDismissed] = useState(false);
	const pendingDraft = (group && forms.get(formKey)) ?? null;
	const draftIsHere = pendingDraft?.version === selectedVersion;

	// Compose-time half of `window.dev3.canSendToAgent`. An older version's form is
	// inert on purpose: it asks a question the newest report has already replaced.
	// The exception is the version the user is part-way through answering — that
	// question is the one in front of them, and refusing to send it would only
	// trade a wiped form for a dead button. The runtime half (is this document
	// actually inside the viewer's frame) lives in the injected bridge, and whether
	// an agent is alive is only knowable at send time — that arrives as a toast.
	const canSendToAgent = Boolean(group)
		&& (selectedVersion === latestArtifactVersion(group) || Boolean(draftIsHere))
		&& !(taskStatus && TERMINAL_STATUSES.includes(taskStatus));

	// Deliberately NOT a dependency of the compose effect below: re-composing the
	// document to change this flag would unmount the iframe and destroy the very
	// input this feature exists to keep. The frame is told instead.
	const canSendRef = useRef(canSendToAgent);
	canSendRef.current = canSendToAgent;
	const themeRef = useRef(themeMode);
	themeRef.current = themeMode;

	useEffect(() => {
		if (!current) return;
		let cancelled = false;
		setSrcDoc(null);
		setError(false);
		setDownloadKind(null);
		assetsRef.current = [];
		// A different document invalidates the query's matches — start it clean
		// instead of showing a counter from the artifact the user just left.
		setQuery("");
		setMatches(null);
		setActiveIndex(-1);
		api.request.readArtifactContent({ artifact: current })
			.then((payload) => {
				if (cancelled) return;
				assetsRef.current = payload.assets;
				setDownloadKind(payload.downloadKind);
				const theme = themeRef.current === "follow" ? currentTheme() : themeRef.current;
				const livePage = isLiveViewerEntry(current) && liveRef.current ? { pageRev: liveRef.current.pageRev } : undefined;
				setSrcDoc(composeArtifactDocument(payload.html, payload.assets, t("artifactViewer.saveImage"), canSendRef.current, theme, livePage));
			})
			.catch(() => { if (!cancelled) setError(true); });
		return () => { cancelled = true; };
	}, [current, t]);

	const postToFrame = useCallback((message: Record<string, unknown>) => {
		frameRef.current?.post(message);
	}, []);

	// The live page learns about store changes (the agent's writes, another tab's) from here.
	useEffect(() => {
		if (!isLive) return;
		function onLiveChange(event: Event) {
			const detail = (event as CustomEvent<{ taskId: string; changes: unknown[] }>).detail;
			if (detail?.taskId === taskId) postToFrame({ type: "dev3-live-change", changes: detail.changes });
		}
		window.addEventListener("rpc:liveArtifactChange", onLiveChange);
		return () => window.removeEventListener("rpc:liveArtifactChange", onLiveChange);
	}, [isLive, taskId, postToFrame]);

	useEffect(() => {
		postToFrame({ type: "dev3-artifact-comment-mode", on: commentMode && canComment });
	}, [commentMode, canComment, srcDoc, postToFrame]);

	// Pins are drawn by the frame from this list; it answers with the ids it
	// could not place, which the panel shows as outdated rather than dropping.
	const pins = useMemo<ArtifactCommentPin[]>(() => artifactComments.map((comment, i) => {
		const anchor = comment.anchor as Extract<ReviewComment["anchor"], { kind: "artifact-element" }>;
		return {
			id: comment.id,
			n: i + 1,
			selector: anchor.selector,
			text: anchor.text,
			heading: anchor.heading,
			resolved: Boolean(comment.resolvedAt),
			active: comment.id === activeCommentId,
		};
	}), [artifactComments, activeCommentId]);
	const postPins = useCallback(() => {
		postToFrame({ type: "dev3-artifact-comment-pins", pins });
	}, [pins, postToFrame]);
	useEffect(() => {
		postPins();
	}, [postPins, srcDoc]);

	useEffect(() => {
		setActiveCommentId(null);
		setUnmatchedIds([]);
	}, [group?.id, selectedVersion]);

	// The frame keeps its own copy of the capability so it never has to be rebuilt
	// to learn the answer changed.
	useEffect(() => {
		postToFrame({ type: "dev3-artifact-can-send", canSend: canSendToAgent });
	}, [canSendToAgent, srcDoc, postToFrame]);

	// Put the unsent answer back the moment its own version is on screen again.
	const restoreDraft = useCallback(() => {
		if (!draftIsHere || !pendingDraft) return;
		postToFrame({ type: "dev3-artifact-draft-restore", draft: pendingDraft.draft });
	}, [draftIsHere, pendingDraft, postToFrame]);

	const openSearch = useCallback(() => {
		setSearchOpen(true);
		// Already open → re-focus the input and select the query for retyping.
		searchBarRef.current?.focusInput();
	}, []);

	const closeSearch = useCallback(() => {
		setSearchOpen(false);
		setQuery("");
		setMatches(null);
		setActiveIndex(-1);
		postToFrame({ type: "dev3-artifact-find-clear" });
		// Hand focus back to the toggle, NOT to the iframe: focusing the frame moves
		// focus into the sandboxed document, whose key events never reach this window
		// — the next Escape (and ⌘F) would silently die.
		searchToggleRef.current?.focus();
	}, [postToFrame]);

	// The search runs inside the opaque-origin iframe; we only ship the query in and
	// read the counter back. Debounced so fast typing doesn't re-walk the document
	// per keystroke, tokened so a slow reply can't overwrite a newer one.
	useEffect(() => {
		if (!searchOpen) return;
		const timer = setTimeout(() => {
			if (!query) {
				searchTokenRef.current++;
				setMatches(null);
				setActiveIndex(-1);
				postToFrame({ type: "dev3-artifact-find-clear" });
				return;
			}
			postToFrame({ type: "dev3-artifact-find", query, token: ++searchTokenRef.current });
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [query, searchOpen, srcDoc, postToFrame]);

	const step = useCallback((delta: 1 | -1) => {
		if (!matches) return;
		postToFrame({ type: "dev3-artifact-find-step", delta, token: ++searchTokenRef.current });
	}, [matches, postToFrame]);

	// Read at send time, not captured when the listener registers: the user may have
	// paged to another artifact between opening the form and clicking send.
	const currentRef = useRef({ title: "", version: 1, versionCount: 1, artifactId: "" });
	currentRef.current = {
		title: current?.title ?? "",
		version: selectedVersion,
		versionCount: group ? latestArtifactVersion(group) : 1,
		artifactId: group?.id ?? "",
	};

	const dismissRef = useRef<() => void>(() => {});
	const escapeFromFrameRef = useRef(false);
	escapeFromFrameRef.current = modal && dev3Agent;
	const onFrameMessage = useCallback((incoming: unknown) => {
		{
			const data = incoming as { type?: string; src?: string; alt?: string; name?: string; fileName?: string; token?: number; matches?: number; index?: number; id?: number; text?: string; fields?: ArtifactDraft["fields"]; custom?: unknown } | null;
			if (!data) return;
			if (data.type === "dev3-artifact-input") { artifactInputSeen(); return; }
			// Keyboard events inside the sandboxed document never reach this window, so
			// the artifact's own ⌘F handler asks us to open the bar.
			if (data.type === "dev3-artifact-find-open") { openSearch(); return; }
			if (data.type === "dev3-artifact-escape") { if (escapeFromFrameRef.current) dismissRef.current(); return; }
			// `dev3.live.*` from the live page: run as the user, answer into the frame.
			if (data.type === "dev3-live-request") {
				const request = data as unknown as { id?: unknown; op?: unknown; args?: unknown };
				if (typeof request.id !== "number" || typeof request.op !== "string") return;
				const id = request.id;
				const op = request.op;
				const reply = (payload: Record<string, unknown>) => frameRef.current?.post({ type: "dev3-live-result", id, ...payload });
				if (!isLiveRef.current) { reply({ ok: false, reason: "unavailable" }); return; }
				const args = request.args && typeof request.args === "object" ? request.args as Record<string, unknown> : {};
				api.request.liveArtifactOp({ taskId, projectId, op, args })
					.then((outcome) => {
						reply(outcome);
						if (op !== "send") return;
						if (outcome.ok) toast.success(t("artifactViewer.messageSent"), { taskId });
						else toast.error(t("artifactViewer.messageFailed"), { taskId });
					})
					.catch((err) => reply({ ok: false, reason: "failed", error: String(err) }));
				return;
			}
			if (data.type === "dev3-artifact-comment-pick") {
				const pick = (data as { pick?: ArtifactCommentPick }).pick;
				if (!pick || typeof pick.selector !== "string") return;
				openPick({ selector: pick.selector, text: String(pick.text ?? ""), heading: pick.heading ?? null });
				setCommentMode(true);
				return;
			}
			if (data.type === "dev3-artifact-comment-exit") { setCommentMode(false); dropPick(); return; }
			if (data.type === "dev3-artifact-comment-focus") {
				const focusId = (data as unknown as { id?: unknown }).id;
				if (typeof focusId !== "string") return;
				setActiveCommentId(focusId);
				setCommentMode(true);
				return;
			}
			if (data.type === "dev3-artifact-comment-placed") {
				const unmatched = (data as { unmatched?: unknown }).unmatched;
				setUnmatchedIds(Array.isArray(unmatched) ? unmatched.filter((id): id is string => typeof id === "string") : []);
				return;
			}
			// The frame reports its unsent form values whenever they stop matching
			// their defaults. Empty and with nothing custom means the form went clean
			// again, so the offer to restore goes away with it.
			if (data.type === "dev3-artifact-draft") {
				const fields = Array.isArray(data.fields) ? data.fields : [];
				const artifactId = currentRef.current.artifactId;
				if (!artifactId) return;
				const key = unsentKey(taskId, "artifact-form", artifactId);
				setDraftDismissed(false);
				if (!fields.length && data.custom === undefined) {
					if (forms.get(key)?.version === currentRef.current.version) forms.delete(key);
					redrawForm((n) => n + 1);
					return;
				}
				forms.set(key, { version: currentRef.current.version, draft: { fields, custom: data.custom } });
				redrawForm((n) => n + 1);
				return;
			}
			if (data.type === "dev3-artifact-find-result") {
				if (data.token !== searchTokenRef.current) return;
				setMatches(typeof data.matches === "number" ? data.matches : 0);
				setActiveIndex(typeof data.index === "number" ? data.index : -1);
				return;
			}
			// An artifact message: the user filled in a form the report drew and
			// clicked send. It goes into this task's agent pane as if they had typed
			// it; the outcome goes back into the frame so the report can render its
			// own state, and to a toast so the click is never silent.
			if (data.type === "dev3-artifact-send") {
				const id = data.id;
				const text = data.text;
				if (typeof id !== "number" || typeof text !== "string") return;
				const reply = (payload: Record<string, unknown>) =>
					frameRef.current?.post({ type: "dev3-artifact-send-result", id, ...payload });
				api.request.sendArtifactMessageToAgent({
					taskId,
					text,
					artifactTitle: currentRef.current.title,
					version: currentRef.current.version,
					versionCount: currentRef.current.versionCount,
				})
					.then((result) => {
						const held = heldBehindPrompt(result);
						reply(held ? { ok: true, held: true } : { ok: true });
						// Held behind the agent's open prompt: the host's toast says so instead.
						if (!held) toast.success(t("artifactViewer.messageSent"), { taskId });
					})
					.catch((err) => {
						reply({ ok: false, reason: "failed", message: String(err) });
						toast.error(t("artifactViewer.messageFailed"), { taskId });
					});
				return;
			}
			// A click on a link to a bundled file (`<a href="audio/a.mp3" download>`):
			// the frame cannot download, so the copied asset is saved from here.
			if (data.type === "dev3-artifact-save-asset") {
				const asset = typeof data.name === "string" ? assetsRef.current.find((item) => item.name === data.name) : undefined;
				const parsed = asset ? parseDataUrl(asset.dataUrl) : null;
				if (!asset || !parsed) { toast.error(t("artifactViewer.fileSaveFailed"), { taskId }); return; }
				try {
					downloadBase64(parsed.base64, parsed.mime, assetFileName(data.fileName, asset.name));
					toast.success(t("artifactViewer.fileSaved"), { taskId });
				} catch {
					toast.error(t("artifactViewer.fileSaveFailed"), { taskId });
				}
				return;
			}
			if (data.type !== "dev3-artifact-save-image" || typeof data.src !== "string") return;
			const parsed = parseDataUrl(data.src);
			if (!parsed) { toast.error(t("artifactViewer.imageSaveFailed"), { taskId }); return; }
			try {
				downloadBase64(parsed.base64, parsed.mime, imageFileName(data.src, data.alt ?? "", parsed.mime, assetsRef.current));
				toast.success(t("artifactViewer.imageSaved"), { taskId });
			} catch {
				toast.error(t("artifactViewer.imageSaveFailed"), { taskId });
			}
		}
	}, [t, taskId, projectId, openSearch, openPick, dropPick]);

	const sendTheme = useCallback(() => {
		const theme = themeMode === "follow" ? currentTheme() : themeMode;
		frameRef.current?.post({ type: "dev3-artifact-theme", theme });
	}, [themeMode]);

	useEffect(() => {
		sendTheme();
	}, [sendTheme]);

	useEffect(() => {
		const observer = new MutationObserver(sendTheme);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
		return () => observer.disconnect();
	}, [sendTheme]);

	// Hide the WebGL terminal behind the viewer (see the component docstring). The
	// docked panel deliberately leaves it alone — it sits beside the terminal, and
	// blanking a live terminal the user can see is worse than the overlay plane.
	useEffect(() => {
		if (!modal) return;
		const el = document.documentElement;
		el.setAttribute("data-artifact-viewer", "open");
		return () => el.removeAttribute("data-artifact-viewer");
	}, [modal]);

	// Covering the page (popup or fullscreen), it holds unsolicited dialogs until it stops.
	// The docked panel does not: the task beside it is live, and it can stay open for hours.
	useHoldUnsolicitedDialogs(modal);

	// Without this the composer behind the popup keeps the keyboard and types unseen.
	useEffect(() => {
		if (modal && dev3Agent) viewerRef.current?.focus({ preventScroll: true });
	}, [modal, dev3Agent]);

	const go = useCallback((delta: number) => {
		// Drop the version pick with the artifact: paging back to an artifact must
		// land on its newest version, never on the one that was open a moment ago —
		// a silently stale version is the confusion this whole feature removes.
		setPick(null);
		setIndex((value) => Math.max(0, Math.min(artifacts.length - 1, value + delta)));
	}, [artifacts.length]);

	// Capture phase + stopPropagation: this lightbox is a modal that owns the
	// keyboard while open, and the App-level handler is registered first and would
	// otherwise navigate out of the task workspace behind it (decision 181).
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			// While searching, arrows belong to the query caret, not to history.
			if (searchOpen) return;
			// Docked, the arrows belong to whatever has focus — the terminal beside
			// the panel is live, and stealing its arrows would break every TUI.
			if (!modal && !viewerRef.current?.contains(document.activeElement)) return;
			event.preventDefault();
			event.stopPropagation();
			go(event.key === "ArrowLeft" ? -1 : 1);
		}
		window.addEventListener("keydown", onKey, { capture: true });
		return () => window.removeEventListener("keydown", onKey, { capture: true });
	}, [go, searchOpen, modal]);

	// Escape is owned by the overlay-layer stack, not by a listener of our own: a
	// modal that opened this lightbox (the archived task modal) registered its
	// capture-phase Escape first and stops immediate propagation, so a private
	// listener here would never run and the modal underneath would close instead.
	// Registering as a layer puts us at the top of that unwind order, one layer
	// per press: search → fullscreen → viewer.
	dismissRef.current = () => {
		if (searchOpen) closeSearch();
		else if (commentMode) { setCommentMode(false); commentDraft.close(); }
		else if (fullscreen) setFullscreen(false);
		else onClose();
	};
	// Only a modal presentation joins that stack. A docked panel must not swallow
	// Escape from the terminal next to it, so there the key is ours only while
	// focus is inside the panel.
	useEffect(() => {
		const el = viewerRef.current;
		if (!el) return;
		if (modal) return registerOverlayLayer(el, () => dismissRef.current());
		function onKey(event: KeyboardEvent) {
			if (event.key !== "Escape") return;
			if (!el?.contains(document.activeElement)) return;
			event.preventDefault();
			event.stopPropagation();
			dismissRef.current();
		}
		window.addEventListener("keydown", onKey, { capture: true });
		return () => window.removeEventListener("keydown", onKey, { capture: true });
	// `dock` is a dependency for its element identity, not its value: re-hosting
	// swaps the wrapper, and a layer registered on the old node never unwinds.
	}, [modal, dock]);

	// ⌘F (Ctrl+F elsewhere) — find inside the artifact. The lightbox is modal, so
	// while it is open the shortcut is unconditionally ours; the browser's native
	// find keeps working everywhere else in remote mode because nothing else
	// mounts this listener. Focus sitting *inside* the iframe is handled by the
	// injected script, which posts `dev3-artifact-find-open` instead.
	useEffect(() => {
		function onFindShortcut(event: KeyboardEvent) {
			const combo = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
			if (!combo || event.shiftKey || event.altKey || event.code !== "KeyF") return;
			// Docked, ⌘F is only ours while focus is in the panel — otherwise it would
			// steal the browser's native find from the rest of the page in remote mode.
			if (!modal && !viewerRef.current?.contains(document.activeElement)) return;
			event.preventDefault();
			event.stopPropagation();
			openSearch();
		}
		window.addEventListener("keydown", onFindShortcut, { capture: true });
		return () => window.removeEventListener("keydown", onFindShortcut, { capture: true });
	}, [openSearch, modal]);

	const addPickedComment = (body: string, andSend: boolean) => {
		if (!pendingPick || !group) return;
		const comment: ReviewComment = {
			id: crypto.randomUUID(),
			body,
			createdAt: new Date().toISOString(),
			anchor: {
				kind: "artifact-element",
				artifactId: group.id,
				version: selectedVersion,
				title: current?.title ?? group.title,
				selector: pendingPick.selector,
				text: pendingPick.text,
				heading: pendingPick.heading,
			},
		};
		commentDraft.close(review.add(comment));
		setActiveCommentId(comment.id);
		if (andSend) send.sendOne(comment);
	};
	const unmatchedSet = useMemo(() => new Set(unmatchedIds), [unmatchedIds]);
	const pickLabel = (pick: ArtifactCommentPick | null) => pick
		? `${current?.title ?? ""} · ${pick.heading ? `${pick.heading} › ` : ""}${pick.text || pick.selector}`
		: "";

	if (!current) return null;

	const download = async () => {
		setDownloading(true);
		try {
			const payload = await api.request.readArtifactDownload({ artifact: current });
			downloadBase64(payload.base64, payload.mime, payload.fileName);
		} catch {
			toast.error(t("artifactViewer.downloadFailed"), { taskId });
		} finally {
			setDownloading(false);
		}
	};
	// Desktop hands the stored file to the OS browser, so relative assets keep
	// resolving. In remote mode that file lives on the host machine, so the tab
	// loads it through a sandboxed link over the artifact's stored folder instead.
	const openInBrowser = () => {
		// The live page opens on the app's loopback server so it stays live in the
		// tab. That server is unreachable from a remote browser, which gets the
		// stored page as a static link instead.
		if (isLive && !isRemote()) {
			api.request.openLiveArtifactInBrowser({ taskId, projectId })
				.catch(() => toast.error(t("artifactViewer.openInBrowserFailed"), { taskId }));
			return;
		}
		const opened = isRemote()
			? openLinkInNewTab(async () => (await api.request.createArtifactLink({ artifact: current })).viewUrl)
			: api.request.openArtifactInBrowser({ artifact: current });
		opened.catch((err) => toast.error(t(err instanceof PopupBlockedError ? "imageViewer.popupBlocked" : "artifactViewer.openInBrowserFailed"), { taskId }));
	};
	const canMakeLive = !isLive && !taskFinished && Boolean(group);
	const makeLive = async () => {
		if (!group) return;
		if (liveEntry) {
			const replace = await confirm({
				title: t("artifactViewer.makeLiveReplaceTitle"),
				message: t("artifactViewer.makeLiveReplaceMessage", { current: liveEntry.title, next: current.title }),
				confirmLabel: t("artifactViewer.makeLiveReplaceConfirm"),
			});
			if (!replace) return;
		}
		try {
			await api.request.adoptLiveArtifact({ taskId, projectId, artifactId: group.id, version: selectedVersion });
			toast.success(t("artifactViewer.madeLive"), { taskId });
			setJumpToLive(true);
		} catch {
			toast.error(t("artifactViewer.makeLiveFailed"), { taskId });
		}
	};
	const iconButton = "flex h-11 w-11 sm:h-8 sm:w-8 flex-shrink-0 items-center justify-center rounded-lg text-fg-3 transition-colors hover:bg-elevated-hover hover:text-fg disabled:opacity-40";
	const themeName = themeMode === "follow"
		? t("artifactViewer.themeFollow")
		: themeMode === "light" ? t("artifactViewer.themeLight") : t("artifactViewer.themeDark");
	const themeLabel = t("artifactViewer.themeMode", { mode: themeName });
	const searchLabel = `${t("artifactViewer.search")} (${isMac() ? "⌘F" : "Ctrl+F"})`;
	const cycleTheme = () => {
		if (themeMode === "follow") setArtifactThemeMode(currentTheme());
		else setArtifactThemeMode(themeMode === currentTheme() ? (themeMode === "light" ? "dark" : "light") : "follow");
	};
	const themeIcon = themeMode === "follow" ? "◐" : themeMode === "light" ? "" : "";

	// One card, three shapes: docked in flow, docked-and-fullscreen over
	// everything, or the popup's centred lightbox.
	const cardClass = dock
		? fullscreen
			? "fixed inset-0 z-[70] flex min-h-0 flex-col overflow-hidden bg-base outline-none"
			: "flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-edge bg-base outline-none"
		: `relative flex min-h-0 flex-col overflow-hidden bg-base outline-none ${fullscreen
			? "h-full w-full rounded-none"
			: "h-full w-full max-w-[2400px] max-h-[1600px] rounded-2xl border border-edge shadow-2xl"}`;

	const card = (
			<section
				ref={viewerRef}
				{...(modal ? { role: "dialog" as const, "aria-modal": true } : {})}
				data-testid="artifact-viewer"
				data-fullscreen={fullscreen ? "true" : "false"}
				data-presentation={offscreen ? "offscreen" : dock ? "docked" : "popup"}
				data-tour-anchor="task.artifact"
				// Docked, it sits beside a live terminal for hours: only working in it holds toasts.
				data-holds-toasts={modal ? "" : "focused"}
				aria-label={t("artifactViewer.regionLabel")}
				tabIndex={-1}
				onClick={(event) => event.stopPropagation()}
				className={cardClass}
			>
				<header className="relative flex flex-shrink-0 items-center gap-2 border-b border-edge bg-raised px-3 py-2">
					<div className={`flex-1 ${onMove ? "min-w-24" : "min-w-0"}`}>
						<div className="flex min-w-0 items-center gap-2">
							{isLive && (
								<span
									data-testid="artifact-viewer-live-badge"
									className="flex flex-shrink-0 items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-micro font-semibold uppercase tracking-wide text-success"
									title={t("artifactViewer.liveHint")}
								>
									<span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
									{t("artifactViewer.liveBadge")}
								</span>
							)}
							<div className="truncate text-sm font-medium text-fg">{current.title}</div>
						</div>
						<div className="truncate text-micro text-fg-muted">{current.name}</div>
					</div>
					{/* Everything but Move and Close scrolls sideways once the panel is too
					    narrow for the full row; those two stay pinned outside it, because a docked
					    panel can be dragged narrower than its own toolbar and the way out
					    must never be the button that gets clipped. */}
					<div
						data-testid="artifact-viewer-actions"
						className="artifact-toolbar-scroll flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain"
					>
					<HelpSpot topicId="viewer.artifact" />
					{group && (
						<ArtifactVersionPicker
							artifact={group}
							selected={selectedVersion}
							onSelect={(version) => setPick({ id: group.id, version })}
						/>
					)}
					{artifacts.length > 1 && (
						<>
							<button type="button" className={iconButton} disabled={index === 0} onClick={() => go(-1)} aria-label={t("artifactViewer.previous")}><span style={{ fontFamily: ICON }}></span></button>
							<span className="flex-shrink-0 whitespace-nowrap font-mono text-xs text-fg-3 tabular-nums">{index + 1} / {artifacts.length}</span>
							<button type="button" className={iconButton} disabled={index === artifacts.length - 1} onClick={() => go(1)} aria-label={t("artifactViewer.next")}><span style={{ fontFamily: ICON }}></span></button>
						</>
					)}
					{canComment && (
						<button
							type="button"
							data-testid="artifact-viewer-comment"
							className={`${iconButton} ${commentMode ? "bg-accent/10 text-accent" : ""}`}
							onClick={() => { setCommentMode((on) => !on); commentDraft.close(); }}
							aria-label={t("artifactViewer.commentMode")}
							aria-pressed={commentMode}
							title={t("artifactViewer.commentMode")}
						><span style={{ fontFamily: ICON }}>{"\uf075"}</span></button>
					)}
					<button
						type="button"
						ref={searchToggleRef}
						data-testid="artifact-viewer-search"
						className={`${iconButton} ${searchOpen ? "bg-accent/10 text-accent" : ""}`}
						onClick={() => (searchOpen ? closeSearch() : openSearch())}
						aria-label={searchLabel}
						aria-pressed={searchOpen}
						title={searchLabel}
					><span style={{ fontFamily: ICON }}>{"\uf002"}</span></button>
					<button
						type="button"
						data-testid="artifact-viewer-theme"
						className={`${iconButton} ${themeMode === "follow" ? "" : "bg-accent/10 text-accent"}`}
						onClick={cycleTheme}
						aria-label={themeLabel}
						title={themeLabel}
					><span style={{ fontFamily: ICON }}>{themeIcon}</span></button>
					<button type="button" className={iconButton} disabled={downloading} onClick={download} aria-label={(downloadKind ?? ((current.assets?.length ?? 0) > 0 ? "zip" : "html")) === "zip" ? t("artifactViewer.downloadZip") : t("artifactViewer.downloadHtml")}><span style={{ fontFamily: ICON }}>{downloading ? "" : ""}</span></button>
					{canMakeLive && (
						<button
							type="button"
							data-testid="artifact-viewer-make-live"
							className={iconButton}
							onClick={makeLive}
							aria-label={t("artifactViewer.makeLive")}
							title={t("artifactViewer.makeLive")}
						><span style={{ fontFamily: ICON }}>{"\uf130"}</span></button>
					)}
					<button
						type="button"
						data-testid="artifact-viewer-open-browser"
						className={iconButton}
						disabled={!srcDoc}
						onClick={openInBrowser}
						aria-label={t("artifactViewer.openInBrowser")}
						title={t("artifactViewer.openInBrowser")}
					><span style={{ fontFamily: ICON }}>{""}</span></button>
					<button type="button" data-testid="artifact-viewer-fullscreen" className={iconButton} onClick={() => setFullscreen((value) => !value)} aria-label={fullscreen ? t("artifactViewer.exitFullscreen") : t("artifactViewer.fullscreen")}><span style={{ fontFamily: ICON }}>{fullscreen ? "" : ""}</span></button>
					</div>
					{onMove && (
						<button
							type="button"
							data-testid="artifact-viewer-move"
							className={iconButton}
							onClick={() => { setFullscreen(false); onMove(); }}
							aria-label={t(dock ? "artifactViewer.toPopup" : "artifactViewer.toSidePanel")}
							title={t(dock ? "artifactViewer.toPopup" : "artifactViewer.toSidePanel")}
						>{dock ? <PopupIcon className="h-4 w-4" /> : <PanelRightIcon className="h-4 w-4" />}</button>
					)}
					<button type="button" data-testid="artifact-viewer-close" className={iconButton} onClick={onClose} aria-label={t("artifactViewer.close")}><span style={{ fontFamily: ICON }}></span></button>
				</header>
				{pendingDraft && !draftIsHere && !draftDismissed && (
					<div
						role="status"
						aria-live="polite"
						data-testid="artifact-draft-notice"
						className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-edge bg-raised px-3 py-2 text-xs text-fg-2"
					>
						<span className="min-w-0 flex-1">{t("artifactViewer.draftKept", { version: pendingDraft.version })}</span>
						<button
							type="button"
							data-testid="artifact-draft-restore"
							className="rounded-md px-2 py-1 font-medium text-accent transition-colors hover:bg-elevated-hover hover:text-accent-emphasis"
							onClick={() => group && setPick({ id: group.id, version: pendingDraft.version })}
						>{t("artifactViewer.draftBack", { version: pendingDraft.version })}</button>
						<button
							type="button"
							data-testid="artifact-draft-dismiss"
							className="rounded-md px-2 py-1 text-fg-3 transition-colors hover:bg-elevated-hover hover:text-fg"
							onClick={() => setDraftDismissed(true)}
							aria-label={t("artifactViewer.draftDismiss")}
							title={t("artifactViewer.draftDismiss")}
						><span style={{ fontFamily: ICON }}></span></button>
					</div>
				)}
				<div className="flex min-h-0 flex-1 bg-base">
				<div className="relative min-h-0 min-w-0 flex-1 bg-base">
					{searchOpen && srcDoc && !error && (
						<FindBar
							ref={searchBarRef}
							placeholder={t("artifactViewer.searchPlaceholder")}
							query={query}
							onQueryChange={setQuery}
							matches={matches}
							activeIndex={activeIndex}
							onStep={step}
							onClose={closeSearch}
						/>
					)}
					{error ? (
						<div className="flex h-full items-center justify-center px-6 text-center text-sm text-danger">{t("artifactViewer.loadFailed")}</div>
					) : srcDoc ? (
						<ArtifactFrame
							ref={frameRef}
							title={current.title}
							document={srcDoc}
							onReady={() => { sendTheme(); restoreDraft(); postPins(); }}
							onMessage={onFrameMessage}
							className="h-full w-full border-0 bg-base"
						/>
					) : (
						<div className="flex h-full items-center justify-center text-sm text-fg-3">{t("artifactViewer.loading")}</div>
					)}
				</div>
				{canComment && commentMode && (
					<ReviewAside
						testId="artifact-review"
						comments={artifactComments}
						review={review}
						send={send}
						outdatedIds={unmatchedSet}
						activeCommentId={activeCommentId}
						onActivate={(id) => {
							setActiveCommentId(id);
							postToFrame({ type: "dev3-artifact-comment-reveal", id });
						}}
						labelFor={(comment, i) => {
							const anchor = comment.anchor as Extract<ReviewComment["anchor"], { kind: "artifact-element" }>;
							return `${i + 1} · ${t("artifactViewer.reviewVersion", { version: anchor.version })} · ${anchor.heading ? `${anchor.heading} › ` : ""}${anchor.text || anchor.selector}`;
						}}
						pendingLabel={pendingPick ? pickLabel(pendingPick) : null}
						onSubmitPick={addPickedComment}
						onCancelPick={() => commentDraft.close()}
						draft={commentDraft}
						hint={t("artifactViewer.commentModeHint")}
						empty={t("artifactViewer.reviewEmpty")}
					/>
				)}
				</div>
			</section>
	);

	// The dock is the panel's own element, so the viewer renders inside the
	// workspace layout; a flip between dock and popup re-hosts this same instance.
	// Behind another tab the dock is hidden but kept, so the iframe survives the switch.
	if (dock) return createPortal(card, dock);

	// Waiting for its task to come back on screen: rendered, so nothing is lost,
	// but out of the layout and out of the accessibility tree.
	if (offscreen) return <div hidden data-testid="artifact-viewer-offscreen">{card}</div>;

	return createPortal(
		<div
			className={`fixed inset-0 z-[70] flex items-center justify-center bg-black/60 outline-none ${fullscreen ? "p-0" : "px-[5vw] py-[5vh]"}`}
			onClick={onClose}
		>
			{card}
		</div>,
		document.body,
	);
}
