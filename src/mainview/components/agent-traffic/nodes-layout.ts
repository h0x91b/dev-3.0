import { taskOrigin } from "../../../shared/types";
import type { KanbanOrder } from "./kanban-order";
import { createTrafficRouter } from "./nodes-routing";
import { baseBus, laneGridLines, planLanes, type LanePlan } from "./wire-lanes";
import { endpointKey, fromKey, toKey, type TrafficNode, type TrafficRecord } from "./traffic-model";

/** Card footprint and the gaps between cards, in scene units (= CSS px at scale 1). */
export const CARD_WIDTH = 300;
/** Tall enough for every row the card draws (head, two title lines, state,
 *  three overview lines, last message) without clipping one mid-glyph. */
export const CARD_HEIGHT = 234;
const COORDINATOR_WIDTH = 370;
const COORDINATOR_HEIGHT = CARD_HEIGHT;
const GAP_X = 52;
const ROW_STEP = 360;
const COORDINATOR_STEP = 340;
/** Horizontal corridor between side-by-side coordinator trees (wide enough for cross-tree wires). */
const TREE_GAP_X = 160;
/** Wrap coordinator trees to a new row past this width so 5+ coordinators stay readable. */
const MAX_TREE_ROW_WIDTH = 4400;
/** What a node occupies on the stage. */
function footprint(node: TrafficNode): { width: number; height: number } {
	return node.task?.taskType === "coordinator"
		? { width: COORDINATOR_WIDTH, height: COORDINATOR_HEIGHT }
		: { width: CARD_WIDTH, height: CARD_HEIGHT };
}

export interface PlacedNode {
	node: TrafficNode;
	x: number;
	y: number;
	width: number;
	height: number;
	/** Distinct partners this node exchanged messages with in the current window. */
	partners: number;
	messages: number;
	/** Coordinator presentation; message volume never assigns a task this role. */
	hub: boolean;
	/** Hibernated: parked in the band at the bottom, greyed, out of the conversation. */
	parked: boolean;
}

export interface PlacedEdge {
	key: string;
	from: string;
	to: string;
	/** Polyline through which a message travels; also the drawn wire. */
	points: { x: number; y: number }[];
	messages: number;
	/** Delivery status of the most recent attempt on this pair. */
	status: string;
	/** Lane this wire took in its corridor; 0 when it is alone there. */
	lane: number;
	/** 1..WIRE_COLORS — which --wire-N token paints it. Stable per pair. */
	colorIndex: number;
	lastAt: number;
	subject: string;
}

export interface TrafficScene {
	placed: PlacedNode[];
	edges: PlacedEdge[];
	groups: { projectId: string; x: number; y: number; width: number; height: number }[];
	width: number;
	height: number;
	/** How many tasks each collapsible band holds, shown or not. */
	quietCount: number;
	parkedCount: number;
	/** True when any visible band has 2+ coordinators, so splitting changes the layout. */
	hasMultipleCoordinators: boolean;
}

export interface SceneOptions {
	/** Draw the tasks that exchanged nothing in this window. Off by default. */
	showQuiet?: boolean;
	/** Draw the hibernated band. Off by default. */
	showParked?: boolean;
	/**
	 * Lay out multiple coordinators in a project as separate side-by-side trees.
	 * Defaults to true; false restores the single stacked-coordinator layout.
	 */
	splitByCoordinator?: boolean;
	/**
	 * Full loaded message history (not cut to the selected time window) used to
	 * assign workers without a coordinator parent to the first coordinator that
	 * wrote to them. Falls back to `records` when omitted.
	 */
	historyRecords?: TrafficRecord[];
	/**
	 * Board column order, from [[kanbanOrder]]. Absent = plain seq order, which is
	 * what a caller with no project list (and the layout's own unit tests) gets.
	 */
	board?: KanbanOrder;
}

interface PairState {
	from: string;
	to: string;
	messages: number;
	status: string;
	lastAt: number;
	subject: string;
}

/** Message pairs, newest attempt winning the pair's status and subject. */
function pairs(records: TrafficRecord[]): Map<string, PairState> {
	const found = new Map<string, PairState>();
	for (const { row } of records) {
		const from = fromKey(row);
		if (!from) continue;
		const to = toKey(row);
		if (from === to) continue;
		const key = [from, to].sort().join("|");
		const at = Date.parse(row.at);
		const existing = found.get(key);
		if (!existing) {
			found.set(key, {
				from,
				to,
				messages: 1,
				status: row.status,
				lastAt: at,
				subject: row.subject ?? "",
			});
			continue;
		}
		existing.messages += 1;
		if (at >= existing.lastAt) {
			existing.lastAt = at;
			existing.status = row.status;
			existing.subject = row.subject ?? "";
			existing.from = from;
			existing.to = to;
		}
	}
	return found;
}

/** Cards that go in the grid, as opposed to the coordinator above it. */
const isWorker = (node: TrafficNode) => node.task?.taskType !== "coordinator";

interface CoordinatorTree {
	coordinator: TrafficNode | null;
	workers: TrafficNode[];
}

interface MeasuredTree extends CoordinatorTree {
	cols: number;
	width: number;
	height: number;
	workerOffsetX: number;
	workerStartY: number;
}

interface TreeRow {
	trees: MeasuredTree[];
	width: number;
	height: number;
}

function originParentKey(node: TrafficNode): string | null {
	if (!node.task) return null;
	const origin = taskOrigin(node.task);
	return origin.kind === "task" ? endpointKey(origin.projectId, origin.taskId) : null;
}

/**
 * Splits a band with 2+ coordinators into one tree per coordinator (plus an
 * optional unassigned cluster). A recorded coordinator parent (`task.origin`)
 * wins; without one, a card goes to the first coordinator that wrote to it
 * (coordinator -> card, from the window-independent history) and stays there
 * regardless of later messages or volume.
 */
function partitionTrees(
	members: TrafficNode[],
	allByKey: Map<string, TrafficNode>,
	historyRecords: TrafficRecord[],
): CoordinatorTree[] {
	const coordinators = members.filter((node) => node.task?.taskType === "coordinator");
	const normal = members.filter(isWorker);
	if (coordinators.length <= 1) {
		return coordinators.length === 0 && normal.length === 0
			? []
			: [{ coordinator: coordinators[0] ?? null, workers: normal }];
	}

	const coordIndex = new Map(coordinators.map((node, index) => [node.key, index]));
	const memberKeys = new Set(members.map((node) => node.key));
	const incoming = new Map<string, { from: string; at: number }[]>();
	for (const { row } of historyRecords) {
		const from = fromKey(row);
		if (!from) continue;
		const to = toKey(row);
		if (from === to || !memberKeys.has(from) || !memberKeys.has(to)) continue;
		const parsed = Date.parse(row.at);
		const at = Number.isFinite(parsed) ? parsed : Infinity;
		let list = incoming.get(to);
		if (!list) {
			list = [];
			incoming.set(to, list);
		}
		list.push({ from, at });
	}

	const assigned = new Map<string, number>();
	// 1. Walk task lineage up to the nearest coordinator in this band.
	for (const worker of normal) {
		const visited = new Set<string>([worker.key]);
		let parentKey = originParentKey(worker);
		while (parentKey && !visited.has(parentKey)) {
			visited.add(parentKey);
			const index = coordIndex.get(parentKey);
			if (index !== undefined) {
				assigned.set(worker.key, index);
				break;
			}
			const parent = allByKey.get(parentKey);
			parentKey = parent ? originParentKey(parent) : null;
		}
	}

	// 2. First coordinator that wrote to this card (coordinator -> card only).
	for (const worker of normal) {
		if (assigned.has(worker.key)) continue;
		const messagesToWorker = incoming.get(worker.key);
		if (!messagesToWorker) continue;
		let bestCoord = -1;
		let earliest = Infinity;
		for (const { from, at } of messagesToWorker) {
			const index = coordIndex.get(from);
			if (index === undefined) continue;
			if (at < earliest || (at === earliest && (bestCoord === -1 || index < bestCoord))) {
				bestCoord = index;
				earliest = at;
			}
		}
		if (bestCoord !== -1) assigned.set(worker.key, bestCoord);
	}

	// 3. Propagate through already-assigned workers: recorded parent first,
	//    then earliest incoming message from an assigned worker (sender -> card).
	let changed = true;
	while (changed) {
		changed = false;
		for (const worker of normal) {
			if (assigned.has(worker.key)) continue;
			const parentKey = originParentKey(worker);
			if (parentKey && assigned.has(parentKey)) {
				assigned.set(worker.key, assigned.get(parentKey)!);
				changed = true;
				continue;
			}
			const messagesToWorker = incoming.get(worker.key);
			if (!messagesToWorker) continue;
			let bestCoord = -1;
			let earliest = Infinity;
			for (const { from, at } of messagesToWorker) {
				const index = assigned.get(from);
				if (index === undefined) continue;
				if (at < earliest || (at === earliest && (bestCoord === -1 || index < bestCoord))) {
					bestCoord = index;
					earliest = at;
				}
			}
			if (bestCoord !== -1) {
				assigned.set(worker.key, bestCoord);
				changed = true;
			}
		}
	}

	const trees: CoordinatorTree[] = coordinators.map((coordinator) => ({ coordinator, workers: [] }));
	const unassigned: TrafficNode[] = [];
	for (const worker of normal) {
		const index = assigned.get(worker.key);
		if (index !== undefined) trees[index].workers.push(worker);
		else unassigned.push(worker);
	}
	if (unassigned.length > 0) trees.push({ coordinator: null, workers: unassigned });
	return trees;
}

function measureBand(
	members: TrafficNode[],
	allByKey: Map<string, TrafficNode>,
	historyRecords: TrafficRecord[],
	grouped: boolean,
): { rows: TreeRow[]; width: number } {
	const trees = partitionTrees(members, allByKey, historyRecords);
	if (trees.length === 0) return { rows: [], width: 0 };

	const singleTree = trees.length === 1;
	const hasAnyCoordinator = trees.some((tree) => tree.coordinator !== null);
	const measured: MeasuredTree[] = trees.map((tree) => {
		const count = tree.workers.length;
		if (singleTree) {
			const cols = count > 24 ? 6 : 5;
			const occupiedCols = grouped ? Math.min(cols, count) : cols;
			const workerWidth = occupiedCols ? occupiedCols * (CARD_WIDTH + GAP_X) - GAP_X : 0;
			const width = Math.max(workerWidth, tree.coordinator ? COORDINATOR_WIDTH : 0);
			const workerOffsetX = grouped ? (width - workerWidth) / 2 : 0;
			const workerStartY = tree.coordinator ? COORDINATOR_STEP : 0;
			const rows = count ? Math.ceil(count / cols) : 0;
			return { ...tree, cols, width, height: workerStartY + rows * ROW_STEP, workerOffsetX, workerStartY };
		}
		const cols = count === 0 ? 0 : count <= 3 ? count : Math.min(5, Math.ceil(Math.sqrt(count)));
		const workerWidth = cols > 0 ? cols * (CARD_WIDTH + GAP_X) - GAP_X : 0;
		const width = Math.max(workerWidth, tree.coordinator ? COORDINATOR_WIDTH : 0);
		const workerOffsetX = (width - workerWidth) / 2;
		const workerStartY = tree.coordinator || hasAnyCoordinator ? COORDINATOR_STEP : 0;
		const rows = cols > 0 ? Math.ceil(count / cols) : 0;
		return { ...tree, cols, width, height: workerStartY + rows * ROW_STEP, workerOffsetX, workerStartY };
	});

	const rows: TreeRow[] = [];
	let current: MeasuredTree[] = [];
	let currentWidth = 0;
	let currentHeight = 0;
	for (const tree of measured) {
		const nextWidth = current.length === 0 ? tree.width : currentWidth + TREE_GAP_X + tree.width;
		if (current.length > 0 && nextWidth > MAX_TREE_ROW_WIDTH) {
			rows.push({ trees: current, width: currentWidth, height: currentHeight });
			current = [tree];
			currentWidth = tree.width;
			currentHeight = tree.height;
		} else {
			current.push(tree);
			currentWidth = nextWidth;
			currentHeight = Math.max(currentHeight, tree.height);
		}
	}
	if (current.length > 0) rows.push({ trees: current, width: currentWidth, height: currentHeight });
	return { rows, width: Math.max(0, ...rows.map((row) => row.width)) };
}

/**
 * Message volume never moves a card: inside each tree (or single grid) the order
 * is the board's column order (when `options.board` is given) and then seq. When
 * `splitByCoordinator` splits 2+ coordinators into separate trees, a card's tree
 * comes from its recorded coordinator parent (`task.origin`) or, without one,
 * the first coordinator that wrote to it in `options.historyRecords` — never
 * from message counts, later traffic, or the selected time window.
 * The board column is read at the replay cursor, so scrubbing back does move a
 * card that has since been completed back to where it actually was.
 */
export function layoutTraffic(
	allNodes: TrafficNode[],
	records: TrafficRecord[],
	options: SceneOptions = {},
): TrafficScene {
	// The person never takes a place on the stage. They are not a work item with
	// a lifetime: they appear over whichever task they just wrote to, say their
	// piece and are gone, so a permanent marker and a permanent fan of wires from
	// it would both claim a presence that does not exist. TrafficNodes draws that
	// appearance transiently, from the message that is playing.
	const nodes = allNodes.filter((node) => !node.user);
	const byKey = new Map(nodes.map((node) => [node.key, node]));
	const state = pairs(records);
	const partners = new Map<string, Set<string>>();
	const messages = new Map<string, number>();
	for (const pair of state.values()) {
		for (const [self, other] of [[pair.from, pair.to], [pair.to, pair.from]]) {
			if (!byKey.has(self)) continue;
			const set = partners.get(self) ?? new Set<string>();
			set.add(other);
			partners.set(self, set);
		}
	}

	for (const { row } of records) {
		for (const key of new Set([fromKey(row), toKey(row)])) {
			if (key && byKey.has(key)) messages.set(key, (messages.get(key) ?? 0) + 1);
		}
	}

	const board = options.board;
	// To Do is board backlog, not conversation, so it never reaches the stage — a
	// message it exchanged does not buy it a card. Its wires go with it: an edge
	// needs BOTH endpoints placed, so nothing is left dangling. Hidden here only —
	// the message log and the replay timeline keep every row either way.
	const eligible = board ? nodes.filter(node => !board.todo(node)) : nodes;
	const sorted = [...eligible].sort((a, b) =>
		(board ? board.rank(a) - board.rank(b) : 0) ||
		(a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) ||
		a.key.localeCompare(b.key),
	);
	const parked = sorted.filter((node) => node.task?.hibernated === true);
	const awake = sorted.filter((node) => !node.task?.hibernated);
	// Eligibility is per project, not per message count: a project whose window
	// holds zero messages still gets its block. Volume decides which cards a
	// *conversation* buries, never whether a board exists — the old zero-message
	// rule erased a whole board from the stage, group box and all.
	const silent = new Set(awake.map((node) => node.projectId));
	for (const node of awake) if (messages.has(node.key)) silent.delete(node.projectId);
	const conversing = (node: TrafficNode) => messages.has(node.key) || silent.has(node.projectId);
	const active = awake.filter(conversing);
	const quiet = awake.filter((node) => !conversing(node));
	const placed: PlacedNode[] = [];
	const positions = new Map<string, PlacedNode>();
	const groups: TrafficScene["groups"] = [];
	const visible = [...active, ...(options.showQuiet ? quiet : []), ...(options.showParked ? parked : [])];
	const projectIds = [...new Set(visible.map(node => node.projectId))].sort();
	const grouped = projectIds.length > 1;
	const splitByCoordinator = options.splitByCoordinator ?? true;
	let hasMultipleCoordinators = false;
	let width = 0;
	let height = 0;
	let groupX = 0;
	let groupY = 0;
	let groupRowHeight = 0;
	const place = (node: TrafficNode, x: number, y: number) => {
		const coordinator = node.task?.taskType === "coordinator";
		const position: PlacedNode = {
			node, x, y,
			...footprint(node),
			partners: partners.get(node.key)?.size ?? 0,
			messages: messages.get(node.key) ?? 0,
			hub: coordinator && !node.task?.hibernated,
			parked: node.task?.hibernated === true,
		};
		placed.push(position);
		positions.set(node.key, position);
		width = Math.max(width, x + position.width);
		height = Math.max(height, y + position.height + 28);
	};
	projectIds.forEach((projectId, projectIndex) => {
		const projectActive = active.filter(node => node.projectId === projectId);
		const projectQuiet = quiet.filter(node => node.projectId === projectId);
		const projectParked = parked.filter(node => node.projectId === projectId);
		const bands = [projectActive, ...(options.showQuiet ? [projectQuiet] : []), ...(options.showParked ? [projectParked] : [])];
		for (const members of bands) {
			if (members.filter(node => node.task?.taskType === "coordinator").length >= 2) {
				hasMultipleCoordinators = true;
			}
		}
		const offsetX = grouped ? groupX + 32 : 0;
		const offsetY = grouped ? groupY + 96 : 0;
		let cursorY = 0;
		let contentHeight = 0;
		const add = (node: TrafficNode, x: number, y: number) => {
			place(node, offsetX + x, offsetY + y);
			contentHeight = Math.max(contentHeight, y + footprint(node).height + 28);
		};
		let gridWidth = 0;
		if (splitByCoordinator) {
			const historyRecords = options.historyRecords ?? records;
			const measuredBands = bands.map(members => measureBand(members, byKey, historyRecords, grouped));
			gridWidth = Math.max(0, ...measuredBands.map(measured => measured.width));
			for (const measured of measuredBands) {
				for (const row of measured.rows) {
					let treeX = (gridWidth - row.width) / 2;
					for (const tree of row.trees) {
						if (tree.coordinator) {
							add(tree.coordinator, treeX + (tree.width - COORDINATOR_WIDTH) / 2, cursorY);
						}
						tree.workers.forEach((node, index) => {
							add(
								node,
								treeX + tree.workerOffsetX + (index % tree.cols) * (CARD_WIDTH + GAP_X),
								cursorY + tree.workerStartY + Math.floor(index / tree.cols) * ROW_STEP,
							);
						});
						treeX += tree.width + TREE_GAP_X;
					}
					cursorY += row.height;
				}
			}
		} else {
			const normalCount = projectActive.filter(isWorker).length;
			const columns = normalCount > 24 ? 6 : 5;
			const occupiedColumns = grouped
				? Math.min(columns, Math.max(...bands.map(members => members.filter(isWorker).length)))
				: columns;
			const workerWidth = occupiedColumns ? occupiedColumns * (CARD_WIDTH + GAP_X) - GAP_X : 0;
			const hasCoordinator = bands.some(members => members.some(node => node.task?.taskType === "coordinator"));
			gridWidth = Math.max(workerWidth, hasCoordinator ? COORDINATOR_WIDTH : 0);
			const workerOffset = grouped ? (gridWidth - workerWidth) / 2 : 0;
			for (const members of bands) {
				const coordinators = members.filter(node => node.task?.taskType === "coordinator");
				const normal = members.filter(isWorker);
				for (const node of coordinators) {
					add(node, (gridWidth - COORDINATOR_WIDTH) / 2, cursorY);
					cursorY += COORDINATOR_STEP;
				}
				normal.forEach((node, index) => {
					add(node, workerOffset + (index % columns) * (CARD_WIDTH + GAP_X), cursorY + Math.floor(index / columns) * ROW_STEP);
				});
				cursorY += Math.ceil(normal.length / columns) * ROW_STEP;
			}
		}
		if (grouped) {
			const group = { projectId, x: groupX, y: groupY, width: gridWidth + 64, height: contentHeight + 128 };
			groups.push(group);
			width = Math.max(width, group.x + group.width);
			height = Math.max(height, group.y + group.height);
			groupRowHeight = Math.max(groupRowHeight, group.height);
			if (projectIndex % 2 === 0) groupX += group.width + 160;
			else {
				groupX = 0;
				groupY += groupRowHeight + 160;
				groupRowHeight = 0;
			}
		}
	});

	const edges: PlacedEdge[] = [];
	const routable: { key: string; pair: PairState; a: PlacedNode; b: PlacedNode }[] = [];
	for (const [key, pair] of state) {
		const a = positions.get(pair.from);
		const b = positions.get(pair.to);
		if (a && b) routable.push({ key, pair, a, b });
	}
	// Lanes are planned across the whole scene before routing: a wire's port and bus
	// depend on how many neighbours share them, and the router's grid has to know
	// every lane coordinate up front or a fanned-out wire falls off the grid.
	const lanes = planLanes(routable.map(({ key, a, b }) => ({ key, a, b })));
	const route = createTrafficRouter(placed, laneGridLines(lanes));
	for (const { key, pair, a, b } of routable) {
		const points = route(wire(a, b, lanes.get(key)), a, b);
		// A blocked endpoint never gets an unsafe straight-line fallback.
		if (!points) continue;
		edges.push({ key, ...pair, points, lane: lanes.get(key)?.lane ?? 0, colorIndex: wireColorIndex(key) });
	}
	return {
		placed, edges, groups,
		width: Math.max(width, CARD_WIDTH),
		height: Math.max(height, CARD_HEIGHT),
		quietCount: quiet.length,
		parkedCount: parked.length,
		hasMultipleCoordinators,
	};
}

/** Routes retain sender-to-recipient direction even when the sender is below. */
function wire(a: PlacedNode, b: PlacedNode, plan?: LanePlan): { x: number; y: number }[] {
	if (Math.abs(a.y - b.y) < 30) {
		const right = b.x > a.x;
		const start = { x: a.x + (right ? a.width : 0), y: a.y + a.height * 0.52 };
		const end = { x: b.x + (right ? 0 : b.width), y: b.y + b.height * 0.52 };
		if (start.y === end.y) return [start, end];
		const middle = (start.x + end.x) / 2;
		return [start, { x: middle, y: start.y }, { x: middle, y: end.y }, end];
	}
	const down = b.y > a.y;
	const [top, bottom] = down ? [a, b] : [b, a];
	const start = { x: plan?.exitX ?? top.x + top.width / 2, y: top.y + top.height };
	const end = { x: plan?.entryX ?? bottom.x + bottom.width / 2, y: bottom.y };
	const bus = plan?.bus ?? baseBus(top, bottom);
	const points = [start, { x: start.x, y: bus }, { x: end.x, y: bus }, end];
	return down ? points : points.reverse();
}

/** How many --wire-N tokens index.css defines, in both themes. */
export const WIRE_COLORS = 16;

/** FNV-1a over the pair key: a connection keeps its colour as neighbours come and go. */
export function wireColorIndex(key: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < key.length; index += 1) {
		hash ^= key.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return (hash % WIRE_COLORS) + 1;
}

/** Rounded-corner path through a polyline — the wire as the browser draws it. */
export function wirePath(points: { x: number; y: number }[], radius = 12): string {
	if (points.length < 2) return "";
	let path = `M ${points[0].x} ${points[0].y}`;
	for (let index = 1; index < points.length - 1; index += 1) {
		const previous = points[index - 1];
		const corner = points[index];
		const next = points[index + 1];
		const inbound = Math.min(radius, distance(previous, corner) / 2);
		const outbound = Math.min(radius, distance(corner, next) / 2);
		const entry = along(corner, previous, inbound);
		const exit = along(corner, next, outbound);
		path += ` L ${entry.x} ${entry.y} Q ${corner.x} ${corner.y} ${exit.x} ${exit.y}`;
	}
	const last = points[points.length - 1];
	return `${path} L ${last.x} ${last.y}`;
}

/** Point a given fraction along the polyline — where a message is right now. */
export function pointAt(
	points: { x: number; y: number }[],
	progress: number,
): { x: number; y: number } {
	const lengths = points.slice(1).map((point, index) => distance(points[index], point));
	const total = lengths.reduce((sum, value) => sum + value, 0);
	if (total === 0) return points[0];
	let travelled = Math.max(0, Math.min(1, progress)) * total;
	for (let index = 0; index < lengths.length; index += 1) {
		if (travelled <= lengths[index] || index === lengths.length - 1) {
			const ratio = lengths[index] === 0 ? 0 : travelled / lengths[index];
			return {
				x: points[index].x + (points[index + 1].x - points[index].x) * ratio,
				y: points[index].y + (points[index + 1].y - points[index].y) * ratio,
			};
		}
		travelled -= lengths[index];
	}
	return points[points.length - 1];
}

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
	Math.hypot(b.x - a.x, b.y - a.y);

function along(
	from: { x: number; y: number },
	towards: { x: number; y: number },
	length: number,
): { x: number; y: number } {
	const span = distance(from, towards);
	if (span === 0) return from;
	return {
		x: from.x + ((towards.x - from.x) / span) * length,
		y: from.y + ((towards.y - from.y) / span) * length,
	};
}
