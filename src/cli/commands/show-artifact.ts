import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve as resolvePath } from "node:path";
import { artifactSizeProblems, formatArtifactMegabytes, formatArtifactSizeProblems } from "../../shared/artifact-size-limits";
import { CLI_EXIT_CODE_ARTIFACT_TOO_LARGE } from "../../shared/cli-exit-codes";
import { MAX_SHARED_ARTIFACT_ASSETS, SHARED_ARTIFACT_ASSET_EXTS, SHARED_MEDIA_EXTS } from "../../shared/types";
import { resolveValue } from "../args";
import { projectArtifactsOff } from "../artifacts-off";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { exitError, exitUsage } from "../output";
import { sendRequest } from "../socket-client";

const ASSET_EXTS = new Set(SHARED_ARTIFACT_ASSET_EXTS);
const MEDIA_EXTS = new Set(SHARED_MEDIA_EXTS);
const VALUE_FLAGS = new Set(["title", "task", "task-id", "project", "artifact-id"]);
const BOOL_FLAGS = new Set(["new"]);
const TEXT_EXTS = new Set([".md", ".markdown", ".txt"]);

function nextValue(argv: string[], index: number, flag: string): { value: string; index: number } {
	const next = argv[index + 1];
	if (!next || next.startsWith("--")) exitUsage(`--${flag} requires a value`);
	return { value: resolveValue(next), index: index + 1 };
}

/**
 * A report directory publishes as a unit: every CSS, classic JavaScript, raster,
 * MP4/WebM video and MP3/M4A/WAV/OGG audio file under it is an asset, so the author names one path instead
 * of five. Only a directory is walked — a bare `.html` in a worktree root must
 * not slurp the repository around it.
 */
function collectDirectoryAssets(dir: string, htmlPath: string): string[] {
	const found: string[] = [];
	const walk = (current: string) => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const full = join(current, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && full !== htmlPath && ASSET_EXTS.has(extname(entry.name).slice(1).toLowerCase())) found.push(full);
		}
	};
	walk(dir);
	return found.sort();
}

/**
 * Resolve what a publish names — a report directory, an `.html` (+ `--assets`) or
 * a `.md`/`.txt` — into absolute paths, refusing early what the app would refuse.
 * Every size cap is checked over ALL files before anything is sent, and a refusal
 * names each offending file at once (exit 55). Shared by `dev3 show-artifact` and
 * `dev3 live publish`.
 */
export function resolveArtifactSource(html: string, assets: string[]): { htmlPath: string; assetPaths: string[] } {
	let htmlPath = resolvePath(process.cwd(), html);
	let walkedDir: string | null = null;
	let pageFromDir = false;
	if (existsSync(htmlPath) && statSync(htmlPath).isDirectory()) {
		const indexPath = join(htmlPath, "index.html");
		if (!existsSync(indexPath) || !statSync(indexPath).isFile()) exitUsage(`No index.html in ${html} — pass the .html file directly.`);
		if (!assets.length) {
			assets.push(...collectDirectoryAssets(htmlPath, indexPath));
			walkedDir = html;
		}
		htmlPath = indexPath;
		pageFromDir = true;
	}
	if (!existsSync(htmlPath) || !statSync(htmlPath).isFile()) exitUsage(`Artifact file not found: ${html}`);
	const sourceExt = extname(htmlPath).toLowerCase();
	if (sourceExt !== ".html" && !TEXT_EXTS.has(sourceExt)) exitUsage(`Artifact must be an .html, .md or .txt file: ${html}`);
	if (TEXT_EXTS.has(sourceExt) && assets.length) exitUsage("A Markdown or text artifact takes no --assets — publish an .html report to bundle files.");
	if (assets.length > MAX_SHARED_ARTIFACT_ASSETS) exitUsage(`Too many assets: ${assets.length} (max ${MAX_SHARED_ARTIFACT_ASSETS}). Publish the .html file with an explicit --assets list.`);

	const sized = assets.map((path) => {
		const absolute = resolvePath(process.cwd(), path);
		if (!existsSync(absolute) || !statSync(absolute).isFile()) exitUsage(`Asset file not found: ${path}`);
		const ext = extname(absolute).replace(/^\./, "").toLowerCase();
		if (!ASSET_EXTS.has(ext)) exitUsage(`Unsupported artifact asset type "${ext || "(none)"}": ${path}`);
		const label = walkedDir ? relative(process.cwd(), absolute) || absolute : path;
		return { absolute, label, bytes: statSync(absolute).size, media: MEDIA_EXTS.has(ext) };
	});
	const pageLabel = pageFromDir ? relative(process.cwd(), htmlPath) || htmlPath : html;
	const problems = artifactSizeProblems({ page: { label: pageLabel, bytes: statSync(htmlPath).size }, assets: sized });
	if (problems.length) {
		const { headline, lines } = formatArtifactSizeProblems(problems);
		if (walkedDir && problems.some((problem) => problem.scope !== "page")) {
			lines.push(`Every CSS, JS, image, video and audio file under ${walkedDir} is bundled: move unused sources out of it, or name the files with --assets.`);
		}
		exitError(headline, lines.join("\n"), CLI_EXIT_CODE_ARTIFACT_TOO_LARGE);
	}
	return { htmlPath, assetPaths: sized.map((asset) => asset.absolute) };
}

/**
 * `dev3 show-artifact ./report-dir --title "Report"` publishes `index.html` plus
 * every asset under the directory; `dev3 show-artifact report.html --assets
 * app.css chart.png` names them by hand. A `.md` or `.txt` file publishes as
 * text into the same viewer — the exception, for an explicit request for that
 * format; the template directory is the default for any human-facing report.
 */
export async function handleShowArtifact(argv: string[], socketPath: string, context: CliContext | null): Promise<void> {
	let html = "";
	let collectingAssets = false;
	const assets: string[] = [];
	const flags: Record<string, string> = {};

	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === "--assets") {
			collectingAssets = true;
			continue;
		}
		if (token.startsWith("--assets=")) {
			collectingAssets = true;
			const value = resolveValue(token.slice("--assets=".length));
			if (value) assets.push(value);
			continue;
		}
		if (token.startsWith("--")) {
			collectingAssets = false;
			const eq = token.indexOf("=");
			const key = token.slice(2, eq === -1 ? undefined : eq);
			if (BOOL_FLAGS.has(key) && eq === -1) {
				flags[key] = "true";
				continue;
			}
			if (!VALUE_FLAGS.has(key)) exitUsage(`Unknown flag: --${key}`);
			if (eq !== -1) flags[key] = resolveValue(token.slice(eq + 1));
			else {
				const result = nextValue(argv, i, key);
				flags[key] = result.value;
				i = result.index;
			}
			continue;
		}
		const value = resolveValue(token);
		if (collectingAssets) assets.push(value);
		else if (!html) html = value;
		else exitUsage(`Unexpected path: ${token}. Put local assets after --assets.`);
	}

	if (!html) exitUsage('Usage: dev3 show-artifact <report-dir | file.html | notes.md | notes.txt> [--assets <file...>] [--title "..."] [--artifact-id <slug>] [--new] [--task <id>]');
	const { htmlPath, assetPaths } = resolveArtifactSource(html, assets);

	const rawTaskId = flags.task || flags["task-id"] || context?.taskId;
	if (!rawTaskId) exitUsage("No task in context. Run inside a worktree or pass --task <id> / --task-id <id>.");
	const params: Record<string, unknown> = {
		taskId: expandShortId(rawTaskId, context),
		htmlPath,
		assetPaths,
	};
	const projectId = resolveProjectId(flags.project, context);
	if (projectId) params.projectId = projectId;
	if (flags.title?.trim()) params.title = flags.title.trim();
	// Re-publishing groups on --artifact-id, else on the title. --new opts out
	// entirely, so a genuinely different report never lands as someone's version.
	if (flags["artifact-id"]?.trim()) params.artifactId = flags["artifact-id"].trim();
	if (flags.new === "true") params.forceNew = true;

	const response = await sendRequest(socketPath, "ui.show-artifact", params);
	if (!response.ok) exitError(response.error || "Failed to show artifact");
	const data = response.data as {
		delivered: boolean; stored: number; taskId: string; queued?: boolean; suppressed?: boolean; version?: number;
		reusedAssets?: number; reusedBytes?: number;
	};
	// Naming the version is how an agent that just re-ran the same command learns
	// it updated an artifact instead of adding one.
	const version = typeof data.version === "number" && data.version > 1 ? ` (version ${data.version})` : "";
	if (data.queued) process.stdout.write(`Stored artifact${version} — viewer queued until Focus Mode ends.\n`);
	else if (data.suppressed) process.stdout.write(`Stored artifact${version} — focus mode is on, viewer not opened.\n`);
	else if (!data.delivered) process.stdout.write(`Stored artifact${version}, but the app has no open window — nothing was shown.\n`);
	else process.stdout.write(`Shared artifact${version} to task ${data.taskId.slice(0, 8)}.\n`);
	const reusedLine = artifactReuseLine(data);
	if (reusedLine) process.stdout.write(reusedLine);
	// Published all the same: the user may have asked for this one, and only the agent knows.
	if (projectArtifactsOff(projectId)) {
		process.stdout.write("Note: the user turned dev3 artifacts off for this project. Publish one only when they ask for a dev3 artifact by name.\n");
	}
}

/** Said only when a publish stored nothing new for some large files: they are shared with an earlier version. */
export function artifactReuseLine(data: { reusedAssets?: number; reusedBytes?: number }): string {
	const count = data.reusedAssets ?? 0;
	if (count <= 0) return "";
	const files = count === 1 ? "1 unchanged file" : `${count} unchanged files`;
	return `Reused ${files} (${formatArtifactMegabytes(data.reusedBytes ?? 0)}) from an earlier version instead of storing a new copy.\n`;
}
