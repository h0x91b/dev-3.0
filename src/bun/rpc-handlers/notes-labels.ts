import type { ColumnAgentConfig, CustomColumn, Label, NoteSource, Project, SharedImage, Task, TaskStatus } from "../../shared/types";
import { LABEL_COLORS, isSharedModel, mapSharedMedia } from "../../shared/types";
import type { AgentMessageLogPage } from "../../shared/agent-message-log";
import type { NotificationLogPage } from "../../shared/notification-log";
import * as data from "../data";
import { messageLogDir, readAgentMessageLog as readMessageLog } from "../agent-message-log";
import { watchAgentMessageLog } from "../agent-message-log-watch";
import { readNotificationLog as readNotifications } from "../notification-log";
import { getPushMessage, log } from "./shared";
import { dispatchLifecycleEvent } from "../lifecycle/service";
import * as taskNotes from "../board-operations/task-notes";
import * as labels from "../board-operations/labels";
import { boardPorts } from "../board-operations/runtime";
import { USER_ACTOR } from "../board-operations/types";
import { saveModelPreview as storeModelPreview } from "../shared-models";
import { deleteSharedMedia as deleteStoredSharedMedia, previewSharedMediaDelete } from "../shared-media-delete";

async function createLabel(params: { projectId: string; name: string; color?: string }): Promise<Label> {
	log.info("→ createLabel", { projectId: params.projectId, name: params.name });
	const { result: label } = await labels.createLabel(boardPorts, params.projectId, { name: params.name, color: params.color });
	log.info("← createLabel done", { labelId: label.id });
	return label;
}

async function updateLabel(params: { projectId: string; labelId: string; name?: string; color?: string }): Promise<Label> {
	log.info("→ updateLabel", { projectId: params.projectId, labelId: params.labelId });
	const { result: label, verdict } = await labels.updateLabel(boardPorts, params.projectId, params.labelId, { name: params.name, color: params.color });
	log.info("← updateLabel done", { labelId: label.id, verdict });
	return label;
}

async function deleteLabel(params: { projectId: string; labelId: string }): Promise<void> {
	log.info("→ deleteLabel", { projectId: params.projectId, labelId: params.labelId });
	const { result } = await labels.deleteLabel(boardPorts, params.projectId, params.labelId);
	log.info("← deleteLabel done", { removed_from_tasks: result.removedFromTasks });
}

async function createCustomColumn(params: { projectId: string; name: string; color?: string }): Promise<CustomColumn> {
	log.info("→ createCustomColumn", { projectId: params.projectId, name: params.name });
	const { project, result: column } = await data.updateProjectWith(params.projectId, async (currentProject) => {
		const columns = currentProject.customColumns ?? [];
		const usedColors = new Set(columns.map((existingColumn) => existingColumn.color));
		const color = params.color ?? LABEL_COLORS.find((candidate) => !usedColors.has(candidate)) ?? LABEL_COLORS[columns.length % LABEL_COLORS.length];
		const newColumn: CustomColumn = {
			id: crypto.randomUUID(),
			name: params.name.trim(),
			color,
			llmInstruction: "",
		};
		return {
			updates: { customColumns: [...columns, newColumn] },
			result: newColumn,
		};
	});
	getPushMessage()?.("projectUpdated", { project });
	log.info("← createCustomColumn done", { columnId: column.id });
	return column;
}

async function updateCustomColumn(params: { projectId: string; columnId: string; name?: string; color?: string; llmInstruction?: string; agentConfig?: ColumnAgentConfig | null }): Promise<CustomColumn> {
	log.info("→ updateCustomColumn", { projectId: params.projectId, columnId: params.columnId });
	const { project, result: updated } = await data.updateProjectWith(params.projectId, async (currentProject) => {
		const columns = currentProject.customColumns ?? [];
		const idx = columns.findIndex((column) => column.id === params.columnId);
		if (idx === -1) throw new Error(`Custom column not found: ${params.columnId}`);
		const nextColumn: CustomColumn = {
			...columns[idx],
			...(params.name !== undefined ? { name: params.name.trim() } : {}),
			...(params.color !== undefined ? { color: params.color } : {}),
			...(params.llmInstruction !== undefined ? { llmInstruction: params.llmInstruction } : {}),
			...(params.agentConfig !== undefined ? { agentConfig: params.agentConfig ?? undefined } : {}),
		};
		const newColumns = [...columns];
		newColumns[idx] = nextColumn;
		return {
			updates: { customColumns: newColumns },
			result: nextColumn,
		};
	});
	getPushMessage()?.("projectUpdated", { project });
	log.info("← updateCustomColumn done", { columnId: updated.id });
	return updated;
}

async function renameBuiltinColumn(params: { projectId: string; status: TaskStatus; name: string | null }): Promise<Project> {
	log.info("→ renameBuiltinColumn", { projectId: params.projectId, status: params.status, name: params.name });
	const { project: updated } = await data.updateProjectWith(params.projectId, async (currentProject) => {
		const labels = { ...(currentProject.customStatusLabels ?? {}) };
		if (params.name === null || params.name.trim() === "") {
			delete labels[params.status];
		} else {
			labels[params.status] = params.name.trim();
		}
		return {
			updates: {
				customStatusLabels: Object.keys(labels).length > 0 ? labels : undefined,
			},
			result: undefined,
		};
	});
	getPushMessage()?.("projectUpdated", { project: updated });
	log.info("← renameBuiltinColumn done", { status: params.status });
	return updated;
}

async function deleteCustomColumn(params: { projectId: string; columnId: string }): Promise<void> {
	log.info("→ deleteCustomColumn", { projectId: params.projectId, columnId: params.columnId });
	const project = await data.getProject(params.projectId);
	const { project: updatedProject } = await data.updateProjectWith(params.projectId, async (currentProject) => ({
		updates: {
			customColumns: (currentProject.customColumns ?? []).filter((column) => column.id !== params.columnId),
		},
		result: undefined,
	}));
	const tasks = await data.loadTasks(project);
	const affectedTasks = tasks.filter((task) => task.customColumnId === params.columnId);
	for (const task of affectedTasks) {
		await dispatchLifecycleEvent(project.id, task.id, {
			type: "moveRequested",
			target: { customColumnId: null },
			launchColumnAgent: false,
		}, { project, task });
	}
	getPushMessage()?.("projectUpdated", { project: updatedProject });
	log.info("← deleteCustomColumn done", { removed_from_tasks: affectedTasks.length });
}

async function moveTaskToCustomColumn(params: { taskId: string; projectId: string; customColumnId: string | null }): Promise<Task> {
	log.info("→ moveTaskToCustomColumn", params);
	const project = await data.getProject(params.projectId);
	if (params.customColumnId !== null) {
		const column = (project.customColumns ?? []).find((candidate) => candidate.id === params.customColumnId);
		if (!column) throw new Error(`Custom column not found: ${params.customColumnId}`);
	}
	const updated = await dispatchLifecycleEvent(project.id, params.taskId, {
		type: "moveRequested",
		target: { customColumnId: params.customColumnId },
	});
	log.info("← moveTaskToCustomColumn done", { taskId: params.taskId, customColumnId: params.customColumnId });
	return updated;
}

async function reorderColumns(params: { projectId: string; columnOrder: string[] }): Promise<Project> {
	log.info("→ reorderColumns", { projectId: params.projectId, columnOrder: params.columnOrder });
	const { project: updated, result: reorderedCount } = await data.updateProjectWith(params.projectId, async (project) => {
		const existing = project.customColumns ?? [];
		const reordered = params.columnOrder
			.map((id) => existing.find((column) => column.id === id))
			.filter((column): column is CustomColumn => column !== undefined);
		for (const column of existing) {
			if (!reordered.find((candidate) => candidate.id === column.id)) reordered.push(column);
		}
		return {
			updates: {
				customColumns: reordered,
				columnOrder: params.columnOrder,
			},
			result: reordered.length,
		};
	});
	getPushMessage()?.("projectUpdated", { project: updated });
	log.info("← reorderColumns done", { count: reorderedCount });
	return updated;
}

async function reorderLabels(params: { projectId: string; labelOrder: string[] }): Promise<Project> {
	log.info("→ reorderLabels", { projectId: params.projectId, labelOrder: params.labelOrder });
	const { project, result: count } = await labels.reorderLabels(boardPorts, params.projectId, params.labelOrder);
	log.info("← reorderLabels done", { count });
	return project;
}

async function setTaskLabels(params: { taskId: string; projectId: string; labelIds: string[] }): Promise<Task> {
	log.info("→ setTaskLabels", { taskId: params.taskId, labelIds: params.labelIds });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await labels.changeTaskLabels(boardPorts, project, params.taskId, { mode: "replace", labelIds: params.labelIds }, USER_ACTOR);
	log.info("← setTaskLabels done", { taskId: params.taskId, verdict });
	return task;
}

async function markTaskSharedItemsRead(params: {
	taskId: string;
	projectId: string;
	kind: "images" | "artifacts";
	itemIds: string[];
}): Promise<Task> {
	const project = await data.getProject(params.projectId);
	const itemIds = new Set(params.itemIds);
	const { task } = await data.updateTaskWith(project, params.taskId, (current) => {
		if (params.kind === "images") {
			// "images" is the viewer's whole history, clips and models included.
			const updates = mapSharedMedia(current, (item) => (itemIds.has(item.id) && item.isUnread ? { ...item, isUnread: false } : item));
			return { updates, result: undefined };
		}
		return {
			updates: {
				sharedArtifacts: (current.sharedArtifacts ?? []).map((artifact) =>
					itemIds.has(artifact.id) && artifact.isUnread ? { ...artifact, isUnread: false } : artifact,
				),
			},
			result: undefined,
		};
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** What deleting these clips would remove and free; nothing is touched. */
async function previewSharedMediaDeletion(params: { taskId: string; projectId: string; mediaIds: string[]; skipRefused?: boolean }) {
	const project = await data.getProject(params.projectId);
	return previewSharedMediaDelete(project, params.taskId, params.mediaIds, data.loadTasksUnfiltered, { skipRefused: params.skipRefused });
}

/** Keep (pin) or release one shared item; automatic cleanup skips pinned items. */
async function setSharedMediaPinned(params: { taskId: string; projectId: string; mediaId: string; pinned: boolean }): Promise<Task> {
	const project = await data.getProject(params.projectId);
	const { task } = await data.updateTaskWith(project, params.taskId, (current) => {
		const updates = mapSharedMedia(current, (item) => {
			if (item.id !== params.mediaId || item.removedAt) return item;
			if (params.pinned) return item.pinnedAt ? item : { ...item, pinnedAt: Date.now() };
			const { pinnedAt: _pinnedAt, ...rest } = item;
			return rest;
		});
		return { updates, result: undefined };
	});
	log.info("setSharedMediaPinned", { taskId: params.taskId, pinned: params.pinned });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** Keeps the picture the first viewer drew of a model, so no other window has to load the whole file for a thumbnail. */
async function saveModelPreview(params: { taskId: string; projectId: string; mediaId: string; base64: string }): Promise<void> {
	const project = await data.getProject(params.projectId);
	const wants = (item: SharedImage) => item.id === params.mediaId && isSharedModel(item) && !item.preview && !item.removedAt;
	if (!(await data.getTask(project, params.taskId)).sharedModels?.some(wants)) return;
	const preview = await storeModelPreview(project, params.mediaId, params.base64);
	if (!preview) throw new Error("Not a preview picture");
	const { task } = await data.updateTaskWith(project, params.taskId, (current) => ({ updates: mapSharedMedia(current, (item) => (wants(item) ? { ...item, preview } : item)), result: undefined }));
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
}

/** Frees disk by deleting stored show-media clips; records stay as tombstones. */
async function deleteSharedMedia(params: { taskId: string; projectId: string; mediaIds: string[]; skipRefused?: boolean }) {
	const project = await data.getProject(params.projectId);
	log.info("→ deleteSharedMedia", { taskId: params.taskId, count: params.mediaIds.length });
	const { task, summary } = await deleteStoredSharedMedia(project, params.taskId, params.mediaIds, {
		updateTaskWith: data.updateTaskWith,
		skipRefused: params.skipRefused,
	});
	log.info("← deleteSharedMedia done", { taskId: params.taskId, count: summary.count, freeableBytes: summary.freeableBytes, failed: summary.failed.length, skipped: summary.skipped.length });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return { task, summary };
}

async function addTaskNote(params: { taskId: string; projectId: string; content: string; source?: NoteSource }): Promise<Task> {
	log.info("→ addTaskNote", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	const { task, note } = await taskNotes.addNote(boardPorts, project, params.taskId, params.content, USER_ACTOR, params.source);
	log.info("← addTaskNote done", { taskId: params.taskId, noteId: note.id });
	return task;
}

async function updateTaskNote(params: { taskId: string; projectId: string; noteId: string; content: string }): Promise<Task> {
	log.info("→ updateTaskNote", { taskId: params.taskId, noteId: params.noteId });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await taskNotes.updateNote(boardPorts, project, params.taskId, params.noteId, params.content);
	log.info("← updateTaskNote done", { taskId: params.taskId, noteId: params.noteId, verdict });
	return task;
}

async function deleteTaskNote(params: { taskId: string; projectId: string; noteId: string }): Promise<Task> {
	log.info("→ deleteTaskNote", { taskId: params.taskId, noteId: params.noteId });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await taskNotes.deleteNote(boardPorts, project, params.taskId, params.noteId);
	log.info("← deleteTaskNote done", { taskId: params.taskId, noteId: params.noteId, verdict });
	return task;
}

/**
 * Read the project's message log. Read-only and never throws on a missing file: a
 * project that has had no agent traffic yet answers with an empty page rather than
 * an error the caller has to special-case.
 */
async function readAgentMessageLog(params: { projectId: string; limit?: number }): Promise<AgentMessageLogPage> {
	const project = await data.getProject(params.projectId);
	watchAgentMessageLog(project.id, messageLogDir(project));
	return readMessageLog(project, params.limit);
}

/**
 * Read the global notification archive. Read-only; a machine that has never had a
 * notification answers with an empty page rather than an error, and the empty
 * page's null day range is what "collection has not started here" looks like.
 */
async function readNotificationLog(params: { limit?: number; projectIds?: string[] }): Promise<NotificationLogPage> {
	return readNotifications({ limit: params.limit, projectIds: params.projectIds });
}

export const notesLabelsHandlers = {
	readAgentMessageLog,
	readNotificationLog,
	createLabel,
	updateLabel,
	deleteLabel,
	createCustomColumn,
	updateCustomColumn,
	renameBuiltinColumn,
	deleteCustomColumn,
	moveTaskToCustomColumn,
	reorderColumns,
	reorderLabels,
	setTaskLabels,
	markTaskSharedItemsRead,
	deleteSharedMedia,
	previewSharedMediaDelete: previewSharedMediaDeletion,
	setSharedMediaPinned,
	saveModelPreview,
	addTaskNote,
	updateTaskNote,
	deleteTaskNote,
};
