/**
 * What the pictures of closed tasks' dev3 Agent chats take, and what the daily cleanup will remove of them and when.
 * Read-only: `src/bun/chat-image-retention.ts` removes them. decisions/2026/12/25/closed-chat-images-go-after-30-days.md
 */
import { readFileSync } from "node:fs";
import { chatFolders, chatImageFiles, chatSessionFiles } from "../../bun/chat-image-files";
import { inlineImagesIn } from "../../bun/harness/stored-images";
import { CHAT_IMAGE_RETENTION_DAYS, chatImagesRemoveAt } from "../../shared/chat-image-retention";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { formatBytes, readProjects, readTasks, type RawTask, type WorktreeScanDeps } from "./doctor-worktrees";
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";

const DAY_MS = 24 * 60 * 60 * 1000;

interface Amount {
	files: number;
	bytes: number;
}

export interface ChatImageReport {
	/** Everything the pictures of closed tasks take, inside sessions too. */
	closed: Amount;
	/** Of those, what the next daily runs remove. */
	due: Amount;
	/** Of those, what becomes due within the retention time from now. */
	soon: Amount;
	removed: Amount;
	/** False when the user turned the daily cleanup off. */
	enabled: boolean;
}

type Deps = Pick<WorktreeScanDeps, "dev3Home" | "now" | "readFile">;

function readJson(deps: Deps, name: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(deps.readFile(`${deps.dev3Home}/${name}`)) as unknown;
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** One chat's pictures: files of their own, and those an older dev3 left inside its sessions. */
function picturesOf(chat: string): Amount {
	const total = { files: 0, bytes: 0 };
	for (const file of chatImageFiles(chat)) {
		total.files++;
		total.bytes += file.bytes;
	}
	for (const { file } of chatSessionFiles(chat)) {
		try {
			const { count, chars } = inlineImagesIn(readFileSync(file));
			total.files += count;
			total.bytes += chars;
		} catch {
			// Gone or unreadable: nothing to count.
		}
	}
	return total;
}

export function collectChatImageReport(deps: Deps): ChatImageReport {
	const state = readJson(deps, "worktree-cleanup.json");
	const recorded = Date.parse(String(state.chatImagesStartedAt ?? ""));
	// Before the first run the grace has not started: it would start with a run today.
	const startedAt = Number.isFinite(recorded) ? recorded : deps.now;
	const removed = state.chatImagesRemoved as Partial<Amount> | undefined;
	const report: ChatImageReport = {
		closed: { files: 0, bytes: 0 },
		due: { files: 0, bytes: 0 },
		soon: { files: 0, bytes: 0 },
		removed: { files: removed?.files ?? 0, bytes: removed?.bytes ?? 0 },
		enabled: readJson(deps, "settings.json").autoCleanupTaskHistory !== false,
	};
	const add = (to: Amount, amount: Amount) => {
		to.files += amount.files;
		to.bytes += amount.bytes;
	};
	for (const project of readProjects(deps)) {
		const tasks = new Map<string, RawTask>(readTasks(deps, project).filter((task) => typeof task.id === "string").map((task) => [task.id, task]));
		for (const task of tasks.values()) {
			const at = chatImagesRemoveAt(task, startedAt);
			if (at === null) continue;
			for (const chat of chatFolders(harnessTaskDataDir(deps.dev3Home, project, task.id))) {
				const pictures = picturesOf(chat);
				add(report.closed, pictures);
				if (at <= deps.now) add(report.due, pictures);
				else if (at <= deps.now + CHAT_IMAGE_RETENTION_DAYS * DAY_MS) add(report.soon, pictures);
			}
		}
	}
	return report;
}

const amount = ({ files, bytes }: Amount) => (files === 0 ? "none" : `${files} ${files === 1 ? "image" : "images"}, ${formatBytes(bytes)}`);

export function renderChatImages(report: ChatImageReport): string {
	const lines = [
		`Images of finished tasks in chats with ${OWN_AGENT_FULL_NAME.en}: ${amount(report.closed)}. They go ${CHAT_IMAGE_RETENTION_DAYS} days after the task closed; the text stays.`,
		`  Due now: ${amount(report.due)}. Due within ${CHAT_IMAGE_RETENTION_DAYS} days: ${amount(report.soon)}. Removed so far: ${amount(report.removed)}.`,
	];
	if (!report.enabled) lines.push("  The daily cleanup is off in Settings, so nothing is removed.");
	return `${lines.join("\n")}\n`;
}
