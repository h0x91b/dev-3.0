import { existsSync, statSync } from "node:fs";
import { extname, resolve as resolvePath } from "node:path";
import { sendRequest } from "../socket-client";
import { exitError, exitUsage } from "../output";
import { resolveValue } from "../args";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { isModelPath } from "../../shared/model-media";
import { MAX_SHARED_IMAGE_BYTES, MAX_SHARED_IMAGES_PER_CALL, MAX_SHARED_MEDIA_BYTES, SHARED_IMAGE_EXTS, SHOW_MEDIA_EXTS, compareMismatch, mediaTooLargeDetail, type SharedMediaRequestItem } from "../../shared/types";

interface MediaKind {
	command: string;
	method: string;
	noun: string;
	exts: readonly string[];
	maxBytes: number;
	example: string;
	vsExample: string;
}

const IMAGE: MediaKind = {
	command: "show-image",
	method: "ui.show-image",
	noun: "image",
	exts: SHARED_IMAGE_EXTS,
	maxBytes: MAX_SHARED_IMAGE_BYTES,
	example: "a.png",
	vsExample: "before.png --vs after.png",
};

const MEDIA: MediaKind = {
	command: "show-media",
	method: "ui.show-media",
	noun: "media file",
	exts: SHOW_MEDIA_EXTS,
	maxBytes: MAX_SHARED_MEDIA_BYTES,
	example: "demo.mp4",
	vsExample: "v1.mp4 --vs v2.mp4",
};

const CLIP_COPY_TIMEOUT_MS = 5 * 60_000;

// Flags that take a value; anything else with a leading "--" is rejected.
const GLOBAL_VALUE_FLAGS = new Set(["task", "task-id", "project"]);

function ext(path: string): string {
	return extname(path).replace(/^\./, "").toLowerCase();
}

/**
 * `dev3 show-image <path> [--caption "..."] <path> [--caption "..."] ...` —
 * surface images (screenshots, renders, QA captures) to the human in the running
 * app, bound to the current task, as a clickable history (newest activated
 * first). Paths may be relative to the CWD or absolute; they are copied into the
 * task's worktree so the record survives the original file being deleted.
 *
 * Parsing is ORDER-AWARE (unlike the shared `parseArgs`): a `--caption`/`-c`
 * binds to the image path that immediately precedes it, so each screenshot can
 * carry its own note ("what to look at here"). Global flags (`--task`,
 * `--task-id`, `--project`) may appear anywhere.
 */
export function handleShowImage(argv: string[], socketPath: string, context: CliContext | null): Promise<void> {
	return showFiles(IMAGE, argv, socketPath, context);
}

/**
 * `dev3 show-media <path> [--caption "..."] ...` — the same history and viewer as
 * {@link handleShowImage}, for video (MP4/WebM) and audio (MP3/M4A/WAV/OGG) clips:
 * a QA recording, a demo, a generated voice-over, and for 3D models, which bring the
 * `.bin`, `.mtl` and textures they name in their own folder. The viewer never autoplays.
 *
 * `--vs <path>` after a file shares a second version of it and opens the two
 * compared (side by side or wipe); a `--caption` after the `--vs` path describes
 * that version. Two videos or two images only.
 */
export function handleShowMedia(argv: string[], socketPath: string, context: CliContext | null): Promise<void> {
	return showFiles(MEDIA, argv, socketPath, context);
}

async function showFiles(kind: MediaKind, argv: string[], socketPath: string, context: CliContext | null): Promise<void> {
	const supported = new Set(kind.exts);
	const items: SharedMediaRequestItem[] = [];
	// What the next `--caption` describes: the last path, or the `--vs` version that followed it.
	let captionTarget: { caption?: string } | null = null;
	const flags: Record<string, string> = {};
	const article = kind === IMAGE ? "an" : "a";

	for (let i = 0; i < argv.length; i++) {
		let tok = argv[i];
		if (tok === "-c") tok = "--caption";

		if (tok.startsWith("--")) {
			const eq = tok.indexOf("=");
			let key: string;
			let value: string;
			if (eq !== -1) {
				key = tok.slice(2, eq);
				value = resolveValue(tok.slice(eq + 1));
			} else {
				key = tok.slice(2);
				const next = argv[i + 1];
				if (next !== undefined && !next.startsWith("--")) {
					value = resolveValue(next);
					i++;
				} else {
					value = "";
				}
			}

			if (key === "caption") {
				if (!captionTarget) {
					exitUsage(`\`--caption\` must follow ${article} ${kind.noun} path, e.g. \`dev3 ${kind.command} ${kind.example} --caption "..."\`.`);
				}
				const caption = value.trim();
				if (caption) captionTarget.caption = caption;
			} else if (key === "vs") {
				const a = items[items.length - 1];
				if (!a) exitUsage(`\`--vs\` must follow ${article} ${kind.noun} path, e.g. \`dev3 ${kind.command} ${kind.vsExample}\`.`);
				if (a.vs) exitUsage(`Only one \`--vs\` per ${kind.noun}: ${a.path} is already compared with ${a.vs.path}.`);
				if (!value) exitUsage(`\`--vs\` needs the path of the version to compare with, e.g. \`dev3 ${kind.command} ${kind.vsExample}\`.`);
				a.vs = { path: value };
				captionTarget = a.vs;
			} else if (GLOBAL_VALUE_FLAGS.has(key)) {
				flags[key] = value;
			} else {
				exitUsage(`Unknown flag: --${key}`);
			}
		} else {
			const item: SharedMediaRequestItem = { path: resolveValue(tok) };
			items.push(item);
			captionTarget = item;
		}
	}

	if (items.length === 0) {
		exitUsage(`Usage: dev3 ${kind.command} <path> [--caption "..."] [--vs <path> [--caption "..."]] [<path> ...] [--task <id>]`);
	}
	const fileCount = items.reduce((n, it) => n + (it.vs ? 2 : 1), 0);
	if (fileCount > MAX_SHARED_IMAGES_PER_CALL) {
		exitUsage(`Too many ${kind.noun}s (${fileCount}). Show at most ${MAX_SHARED_IMAGES_PER_CALL} per call.`);
	}

	// Resolve every path to absolute and validate up front — fail fast on the
	// first bad one so the agent gets a clear signal and nothing half-lands.
	const checkFile = (path: string): string => {
		const abs = resolvePath(process.cwd(), path);
		if (!existsSync(abs)) {
			exitUsage(`File not found: ${path}`);
		}
		if (!statSync(abs).isFile()) {
			exitUsage(`Not a file: ${path}`);
		}
		const e = ext(abs);
		if (!supported.has(e)) {
			const hint = kind === IMAGE && SHOW_MEDIA_EXTS.includes(e) ? " For video, audio or a 3D model, use `dev3 show-media`." : e === "blend" ? " Export the Blender file as GLB and show that." : "";
			exitUsage(`Unsupported ${kind.noun} type "${e || "(none)"}" for ${path}. Use: ${kind.exts.join(", ")}.${hint}`);
		}
		const size = statSync(abs).size;
		if (size > kind.maxBytes) {
			const noun = kind.noun[0].toUpperCase() + kind.noun.slice(1);
			exitUsage(`${noun} too large: ${path} (${mediaTooLargeDetail(size, kind.maxBytes)}).${kind !== MEDIA ? "" : isModelPath(abs) ? " Decimate it or compress its textures." : " Trim or re-encode it smaller."}`);
		}
		return abs;
	};
	const withCaption = (path: string, caption?: string) => (caption ? { path, caption } : { path });
	const images: SharedMediaRequestItem[] = [];
	for (const it of items) {
		const resolved: SharedMediaRequestItem = withCaption(checkFile(it.path), it.caption);
		if (it.vs) {
			const vsPath = checkFile(it.vs.path);
			const mismatch = compareMismatch(ext(resolved.path), ext(vsPath));
			if (mismatch) exitUsage(`Cannot compare ${it.path} with ${it.vs.path}: ${mismatch}.`);
			resolved.vs = withCaption(vsPath, it.vs.caption);
		}
		images.push(resolved);
	}

	const rawTaskId = flags.task || flags["task-id"] || context?.taskId;
	if (!rawTaskId) {
		exitUsage("No task in context. Run inside a worktree or pass --task <id> / --task-id <id>.");
	}

	const params: Record<string, unknown> = {
		taskId: expandShortId(rawTaskId, context),
		images,
	};
	const projectId = resolveProjectId(flags.project, context);
	if (projectId) params.projectId = projectId;

	// A clip near the cap can take longer than the default 30 s to copy on a slow disk.
	const resp = kind === MEDIA
		? await sendRequest(socketPath, kind.method, params, { timeoutMs: CLIP_COPY_TIMEOUT_MS })
		: await sendRequest(socketPath, kind.method, params);
	if (!resp.ok) exitError(resp.error || `Failed to show ${kind.noun}`);

	const data = resp.data as { delivered: boolean; stored: number; taskId: string; queued?: boolean; suppressed?: boolean };
	const plural = data.stored === 1 ? kind.noun : `${kind.noun}s`;
	if (data.queued) {
		process.stdout.write(`Stored ${data.stored} ${plural} — viewer queued until Focus Mode ends.\n`);
		return;
	}
	if (data.suppressed) {
		process.stdout.write(`Stored ${data.stored} ${plural} — focus mode is on, viewer not opened.\n`);
		return;
	}
	if (!data.delivered) {
		process.stdout.write(`Stored ${data.stored} ${plural}, but the app has no open window — nothing was shown.\n`);
		return;
	}
	process.stdout.write(`Shared ${data.stored} ${plural} to task ${data.taskId.slice(0, 8)}.\n`);
}
