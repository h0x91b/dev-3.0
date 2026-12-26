import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { redactPaths } from "../shared/redact-paths";
import { similarVents, type SimilarVents, type VentAgentFamily } from "../shared/vents";
import { DEV3_HOME } from "./paths";
import { createLogger } from "./logger";

const log = createLogger("vents");

/**
 * Local-only "vent" feedback store. Each vent is a standalone anonymous
 * markdown file under ~/.dev3.0/vents/. This is how an AI agent reports
 * friction with the dev3 platform itself (CLI, skill, tmux integration, docs)
 * directly to the user running it — no server, no network, no GitHub issue.
 *
 * ANONYMITY IS THE WHOLE POINT: dev3 adds a timestamp, its own version and the
 * agent family (dev3 Agent or terminal), never a project, task, path or account,
 * and takes paths and URLs out of the agent's text. The "platform-only, no PII"
 * contract is taught to the agent. decisions/2026/12/25/dev3-agent-vents-eagerly.md
 */
export const VENTS_DIR = `${DEV3_HOME}/vents`;

/** Caps so an injected or runaway model can't write megabytes to disk. */
const MAX_NAME_LEN = 120;
const MAX_CONTENT_LEN = 8000;

const RECENT_DAYS = 30;
const MAX_RECENT = 300;

export interface VentResult {
	fileName: string;
	path: string;
	name: string;
	/** Recent vents that look like the same problem, so the agent can stop reporting it. */
	similar: SimilarVents;
}

/** The only context a vent carries besides its time. */
export interface VentOrigin {
	version?: string;
	agent?: VentAgentFamily;
	/** The counted failure it reports (`ventKindOf`). */
	kind?: string;
}

/** Titles of the vents written in the last {@link RECENT_DAYS} days, newest first. A file that cannot be read is skipped. */
function recentTitles(now: Date): string[] {
	const since = new Date(now);
	since.setDate(since.getDate() - RECENT_DAYS);
	const first = dateStamp(since);
	const files = readdirSync(VENTS_DIR).filter((file) => /^\d{4}-\d{2}-\d{2}_.*\.md$/.test(file) && file.slice(0, 10) >= first);
	return files.sort().reverse().slice(0, MAX_RECENT).flatMap((file) => {
		try {
			const title = readFileSync(`${VENTS_DIR}/${file}`, "utf-8").split("\n", 1)[0].replace(/^#\s*/, "").trim();
			return title ? [redactPaths(title)] : [];
		} catch {
			return [];
		}
	});
}

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

function dateStamp(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Lowercase kebab slug, ASCII-only, capped — used only for the filename. */
function slugify(name: string): string {
	const slug = name
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60)
		.replace(/-+$/g, "");
	return slug || "vent";
}

/**
 * Write a single anonymous vent markdown file. The filename leads with the
 * full date + time (YYYY-MM-DD_HH-MM) so vents sort chronologically, followed
 * by a short slug of the name. Collisions within the same minute get a numeric
 * suffix. `now` is injectable for deterministic tests.
 */
export function addVent(name: string, content: string, origin: VentOrigin = {}, now: Date = new Date()): VentResult {
	const cleanName = redactPaths(name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LEN)) || "Untitled vent";
	const cleanContent = redactPaths(content.trim().slice(0, MAX_CONTENT_LEN));

	const date = dateStamp(now);
	const time = `${pad(now.getHours())}-${pad(now.getMinutes())}`;
	const slug = slugify(cleanName);

	mkdirSync(VENTS_DIR, { recursive: true });
	const similar = similarVents(cleanName, recentTitles(now));

	let fileName = `${date}_${time}_${slug}.md`;
	let path = `${VENTS_DIR}/${fileName}`;
	let suffix = 2;
	while (existsSync(path)) {
		fileName = `${date}_${time}_${slug}-${suffix}.md`;
		path = `${VENTS_DIR}/${fileName}`;
		suffix++;
	}

	const header = `# ${cleanName}\n\n_${[`${date} ${time.replace("-", ":")}`, origin.version && `dev3 ${origin.version}`, origin.agent, origin.kind && `kind ${origin.kind}`].filter(Boolean).join(" · ")}_\n\n`;
	const body = `${header}${cleanContent}\n`;
	writeFileSync(path, body, "utf-8");

	log.info("Vent recorded", { fileName });
	return { fileName, path, name: cleanName, similar };
}
