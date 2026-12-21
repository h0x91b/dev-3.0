import { useCallback, useEffect, useRef, useState, type Dispatch } from "react";
import { toast } from "../../toast";
import { confirm } from "../../confirm";
import {
	type BranchStatus,
	type MergeRoute,
	type Project,
	type Task,
	type TaskPRBadgeInfo,
	type TaskRebaseOutcome,
	hasGitWorkflow,
	resolveTaskCompareBaseBranch,
} from "../../../shared/types";
import { isLivePullRequest } from "../../utils/taskPrBadge";
import { getTaskOpenMode, taskClosedHomeRoute, type AppAction, type Route } from "../../state";
import { api } from "../../rpc";
import { useT, type TranslationKey } from "../../i18n";
import type { AgentPromptDelivery } from "../../../shared/agent-prompt-delivery";
import { branchStatusCacheKey, readCachedBranchStatus, writeCachedBranchStatus } from "./branchStatusCache";
import { BRANCH_STATUS_POLL_TIMEOUT_MS, BRANCH_STATUS_REFRESH_TIMEOUT_MS, getDefaultTaskCompareRef, requestBranchStatus } from "./branchStatusRequest";
import { mergeCompletionBlocker } from "./mergeCompletionBlocker";
import { moveTaskToStatus } from "../../utils/moveTaskToStatus";
import { offerMergeCompletion } from "../../utils/offerMergeCompletion";
import { startVisibilityAwarePoll } from "../../utils/poll";
import posthog from "../../posthog";
import type { TaskRebaseAction, TaskRebaseProblem } from "../TaskRebaseProblemModal";

interface UseTaskBranchStatusParams {
	task: Task;
	project: Project;
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	isTaskActive: boolean;
	/**
	 * When false the hook is inert: no status polling, no git-op refresh
	 * listener, `branchStatus` stays null. The task header turns it off for a
	 * task with no Git bar. Defaults to true.
	 */
	enabled?: boolean;
}

/**
 * A hand-off refused because a peer message sits unsent in the agent's input box is
 * not a missing terminal: dev3 held back so the user's draft is not submitted with it.
 */
function undeliveredMessageKey(delivery: AgentPromptDelivery, noPaneKey: TranslationKey): TranslationKey {
	return delivery.reason === "input-occupied" ? "infoPanel.agentInputOccupied" : noPaneKey;
}

export function useTaskBranchStatus({
	task,
	project,
	dispatch,
	navigate,
	isTaskActive,
	enabled = true,
}: UseTaskBranchStatusParams) {
	const t = useT();
	const [statusEntry, setStatusEntry] = useState<{ key: string; status: BranchStatus | null }>({
		key: "",
		status: null,
	});
	const [errorEntry, setErrorEntry] = useState<{ key: string; message: string } | null>(null);
	const [rebaseAction, setRebaseAction] = useState<{ taskId: string; action: TaskRebaseAction } | null>(null);
	const [rebaseProblemEntry, setRebaseProblemEntry] = useState<{ taskId: string; problem: TaskRebaseProblem } | null>(null);
	// Keyed by task: switching tasks must neither carry a popup across nor show another task's busy state.
	const rebaseBusy = rebaseAction?.taskId === task.id ? rebaseAction.action : null;
	const rebasing = rebaseBusy !== null;
	const rebaseProblem = rebaseProblemEntry?.taskId === task.id ? rebaseProblemEntry.problem : null;
	const [committing, setCommitting] = useState(false);
	const [merging, setMerging] = useState(false);
	const [pushing, setPushing] = useState(false);
	const [creatingPR, setCreatingPR] = useState(false);
	const [refreshingStatus, setRefreshingStatus] = useState(false);
	const [prStatusEntry, setPrStatusEntry] = useState<{ taskId: string; status: TaskPRBadgeInfo } | null>(null);
	const prStatus = prStatusEntry?.taskId === task.id ? prStatusEntry.status : null;
	const mergeDialogShownRef = useRef<string | null>(null);

	const baseBranch = resolveTaskCompareBaseBranch(task, project);
	const defaultCompareRef = getDefaultTaskCompareRef(baseBranch, project);
	// Derived, not synced by an effect: a one-render lag would read the cache
	// under the previous task's compare ref and flash an empty git line.
	const [compareRefChoice, setCompareRefChoice] = useState<{
		taskId: string;
		defaultRef: string;
		ref: string;
	} | null>(null);
	const compareRef =
		compareRefChoice && compareRefChoice.taskId === task.id && compareRefChoice.defaultRef === defaultCompareRef
			? compareRefChoice.ref
			: defaultCompareRef;

	// Switching tasks reuses this component instance (no `key={task.id}`), so the
	// state alone would show the previous task's numbers. Key the state by
	// task+compare ref and fall back to this task's last known status, which the
	// pending refetch then replaces in place.
	const cacheKey = branchStatusCacheKey(task.id, compareRef);
	const canShowStatus = enabled && isTaskActive && !!task.worktreePath;
	const branchStatus = !canShowStatus
		? null
		: statusEntry.key === cacheKey
			? statusEntry.status
			: readCachedBranchStatus(cacheKey);

	const statusError = canShowStatus && errorEntry?.key === cacheKey ? errorEntry.message : null;

	useEffect(() => {
		if (!enabled) return;
		function onPrStatus(event: Event) {
			const detail = (event as CustomEvent).detail as {
				projectId?: string;
				taskId?: string;
				prNumber: number | null;
				prUrl: string | null;
				autoMergeEnabled?: TaskPRBadgeInfo["autoMergeEnabled"];
				ciStatus: TaskPRBadgeInfo["ciStatus"];
				reviewState: TaskPRBadgeInfo["reviewState"];
				reviewDecision?: TaskPRBadgeInfo["reviewDecision"];
				unresolvedCount: TaskPRBadgeInfo["unresolvedCount"];
				mergeState: TaskPRBadgeInfo["mergeState"];
				checks: TaskPRBadgeInfo["checks"];
				prTitle: TaskPRBadgeInfo["prTitle"];
				isDraft: TaskPRBadgeInfo["isDraft"];
				authorLogin?: TaskPRBadgeInfo["authorLogin"];
				lastCommitAt?: TaskPRBadgeInfo["lastCommitAt"];
			};
			if (detail.projectId !== project.id || detail.taskId !== task.id || detail.prNumber == null) return;
			setPrStatusEntry({
				taskId: task.id,
				status: {
					number: detail.prNumber,
					url: detail.prUrl ?? "",
					autoMergeEnabled: detail.autoMergeEnabled,
					ciStatus: detail.ciStatus,
					reviewState: detail.reviewState,
					reviewDecision: detail.reviewDecision,
					unresolvedCount: detail.unresolvedCount,
					mergeState: detail.mergeState,
					checks: detail.checks ?? [],
					prTitle: detail.prTitle,
					isDraft: detail.isDraft,
					authorLogin: detail.authorLogin,
					lastCommitAt: detail.lastCommitAt,
				},
			});
		}
		window.addEventListener("rpc:taskPrStatus", onPrStatus);
		return () => window.removeEventListener("rpc:taskPrStatus", onPrStatus);
	}, [enabled, project.id, task.id]);

	const prNumber = branchStatus?.prNumber ?? task.prNumber;
	useEffect(() => {
		if (!canShowStatus || prNumber == null) return;
		return startVisibilityAwarePoll({
			fn: async () => {
				await api.request.refreshTaskPrStatus({ taskId: task.id, projectId: project.id, force: false }).catch(() => {});
			},
			intervalMs: 60_000,
		});
	}, [canShowStatus, prNumber, project.id, task.id]);

	const applyStatus = useCallback((key: string, status: BranchStatus) => {
		writeCachedBranchStatus(key, status);
		setStatusEntry({ key, status });
		setErrorEntry(null);
	}, []);

	// A merge offer can be answered after this task view is gone (from the dialog or
	// another surface); only a view still on screen sends the user home.
	const viewMountedRef = useRef(true);
	useEffect(() => {
		viewMountedRef.current = true;
		return () => { viewMountedRef.current = false; };
	}, []);

	const completeTask = useCallback(() => {
		void moveTaskToStatus({
			task,
			project,
			newStatus: "completed",
			dispatch,
			t,
			confirm: false,
			revertOnFailure: false,
			// Land on the user's home surface: fullscreen open-mode → the board,
			// split open-mode → the split task view with nothing selected.
			afterOptimistic: () => { if (viewMountedRef.current) navigate(taskClosedHomeRoute(project.id, getTaskOpenMode())); },
		});
	}, [dispatch, navigate, project, task, t]);

	// Offers the "Branch Merged → complete the task?" offer when the branch is
	// fully merged into its base. `force` is set when the user explicitly clicks
	// the git refresh button: it re-asks even after a prior dismissal or within
	// the same session (bypassing both the in-memory once-guard and the backend
	// suppression), and gives an explicit toast when nothing is mergeable yet.
	const offerMergeCompletionIfMerged = useCallback(
		async (status: BranchStatus, { force }: { force: boolean }) => {
			const blocker = mergeCompletionBlocker(status, { compareRef, baseBranch, taskStatus: task.status });
			if (blocker) {
				if (force) {
					const params = blocker.statusParam
						? { status: t(blocker.statusParam) }
						: blocker.params;
					toast.info(t(blocker.key, params), { taskId: task.id });
				}
				return;
			}

			if (!force && status.mergeCompletionFingerprint && mergeDialogShownRef.current === status.mergeCompletionFingerprint) {
				return;
			}
			// Remember this merged head so the 15s poll does not re-offer it every
			// tick; the primitive re-reserves server-side, this is the client
			// fast-path guard. Set before the prompt so it also covers notice-only
			// and suppressed outcomes.
			if (!force && status.mergeCompletionFingerprint) {
				mergeDialogShownRef.current = status.mergeCompletionFingerprint;
			}

			await offerMergeCompletion({
				context: { task, project },
				t,
				fingerprint: status.mergeCompletionFingerprint,
				reserve: true,
				force,
				onComplete: completeTask,
			});
		},
		[
			baseBranch,
			compareRef,
			completeTask,
			project.id,
			task.branchName,
			task.customTitle,
			task.id,
			task.manualCompletion,
			task.status,
			task.title,
			t,
		],
	);

	// Read through a ref inside the poll: the callback's identity changes with the
	// `task`/`project` objects, which a task-list push replaces on every render —
	// as an effect dep it would restart the poll (and refetch) each time.
	const offerMergeCompletionIfMergedRef = useRef(offerMergeCompletionIfMerged);
	useEffect(() => {
		offerMergeCompletionIfMergedRef.current = offerMergeCompletionIfMerged;
	}, [offerMergeCompletionIfMerged]);

	useEffect(() => {
		if (!canShowStatus) {
			return;
		}

		mergeDialogShownRef.current = null;
		let cancelled = false;

		const fetchStatus = async () => {
			try {
				const status = await requestBranchStatus({
					taskId: task.id,
					projectId: project.id,
					compareRef: compareRef || undefined,
				}, BRANCH_STATUS_POLL_TIMEOUT_MS);

				if (!cancelled) {
					applyStatus(cacheKey, status);
					await offerMergeCompletionIfMergedRef.current(status, { force: false });
				}
			} catch (err) {
				// Polling retries on the next tick; the error keeps the UI from spinning forever.
				if (!cancelled) setErrorEntry({ key: cacheKey, message: String(err) });
			}
		};

		const stop = startVisibilityAwarePoll({ fn: fetchStatus, intervalMs: 15_000 });

		return () => {
			cancelled = true;
			stop();
		};
	}, [
		applyStatus,
		cacheKey,
		canShowStatus,
		compareRef,
		project.id,
		task.id,
	]);

	const handleCreatePR = useCallback(async (autoMerge = false) => {
		if (creatingPR) {
			return;
		}

		setCreatingPR(true);
		try {
			const { delivery } = await api.request.createPullRequest({
				taskId: task.id,
				projectId: project.id,
				autoMerge,
			});
			// Three verdicts, three messages — same shape as the rebase and commit
			// handoffs. Nothing here claims a PR exists: all that is ever proven is
			// that the request reached the agent's pane.
			if (delivery.status === "delivered") {
				toast.info(t("infoPanel.createPRAgentStarted"), { taskId: task.id, quietWhileTaskInView: true });
				posthog.capture("pull_request_created", { auto_merge: autoMerge });
			} else if (delivery.status === "unconfirmed") {
				toast.info(t("infoPanel.createPRAgentUnconfirmed"), { taskId: task.id });
			} else if (delivery.status === "held") {
				// The pane shows a prompt: the app's own toast says it waits for the answer.
				posthog.capture("pull_request_created", { auto_merge: autoMerge });
			} else {
				toast.error(t(undeliveredMessageKey(delivery, "infoPanel.createPRAgentNoPane")), { taskId: task.id });
			}
		} catch (err) {
			toast.error(t("infoPanel.createPRFailed", { error: String(err) }), { taskId: task.id });
		}
		setCreatingPR(false);
	}, [creatingPR, project.id, task.id, t]);

	useEffect(() => {
		if (!enabled) return;
		async function onGitOpCompleted(event: Event) {
			const detail = (event as CustomEvent).detail as {
				taskId: string;
				projectId: string;
				operation: string;
				ok: boolean;
			};

			if (detail.taskId !== task.id) {
				return;
			}

			// A git failure INSIDE the pane produced no toast at all: the error path
			// only fires when the RPC itself throws, and opening the pane always
			// succeeds. So a refused push read as nothing happening unless the user
			// happened to be looking at the pane before it closed.
			if (!detail.ok) {
				const failureKey = {
					push: "infoPanel.pushPaneFailed",
					merge: "infoPanel.mergePaneFailed",
				}[detail.operation];
				if (failureKey) toast.error(t(failureKey as "infoPanel.pushPaneFailed"), { taskId: task.id });
			}

			let refreshedStatus: BranchStatus | null = null;
			try {
				const status = await requestBranchStatus({
					taskId: task.id,
					projectId: project.id,
					compareRef: compareRef || undefined,
					refresh: true,
				}, BRANCH_STATUS_REFRESH_TIMEOUT_MS);
				refreshedStatus = status;
				applyStatus(cacheKey, status);
			} catch {
				// Keep existing state when refresh fails.
			}

			if (detail.operation === "merge" && detail.ok) {
				// Completing the task destroys the worktree — never offer it while
				// uncommitted changes remain.
				if (refreshedStatus && (refreshedStatus.insertions > 0 || refreshedStatus.deletions > 0)) {
					return;
				}
				if (refreshedStatus?.mergeCompletionFingerprint) {
					mergeDialogShownRef.current = refreshedStatus.mergeCompletionFingerprint;
				}
				await offerMergeCompletion({
					context: { task, project },
					t,
					fingerprint: refreshedStatus?.mergeCompletionFingerprint,
					reserve: true,
					onComplete: completeTask,
				});
			}
		}

		window.addEventListener("rpc:gitOpCompleted", onGitOpCompleted);
		return () => window.removeEventListener("rpc:gitOpCompleted", onGitOpCompleted);
	}, [applyStatus, cacheKey, compareRef, completeTask, enabled, handleCreatePR, project.id, task.customTitle, task.id, task.manualCompletion, task.status, task.title, t]);

	// `manual` is the Refresh button: it re-offers a dismissed merge prompt and
	// toasts failures. Opening the phone git sheet refreshes without either.
	const refreshStatus = useCallback(async (manual: boolean) => {
		if (refreshingStatus || !isTaskActive || !task.worktreePath) {
			return;
		}

		setRefreshingStatus(true);
		try {
			const [status] = await Promise.all([requestBranchStatus({
				taskId: task.id,
				projectId: project.id,
				compareRef: compareRef || undefined,
				refresh: true,
			}, BRANCH_STATUS_REFRESH_TIMEOUT_MS),
				task.prNumber != null
					? api.request.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })
					: Promise.resolve(),
			]);
			applyStatus(cacheKey, status);
			if (status.prNumber != null && task.prNumber == null) await api.request.refreshTaskPrStatus({ taskId: task.id, projectId: project.id, force: false });
			await offerMergeCompletionIfMerged(status, { force: manual });
		} catch (err) {
			setErrorEntry({ key: cacheKey, message: String(err) });
			if (manual) toast.error(t("infoPanel.refreshStatusFailed", { error: String(err) }), { taskId: task.id });
		}
		setRefreshingStatus(false);
	}, [applyStatus, cacheKey, compareRef, isTaskActive, offerMergeCompletionIfMerged, project.id, refreshingStatus, task.id, task.prNumber, task.worktreePath, t]);
	const handleRefreshStatus = useCallback(() => refreshStatus(true), [refreshStatus]);
	const refreshStatusQuietly = useCallback(() => refreshStatus(false), [refreshStatus]);

	/**
	 * Every direct rebase step — start, Continue, Abort — runs git in the worktree
	 * and comes back with what git left there. Success is silent (the git bar
	 * refreshes); anything the user must act on opens the rebase popup.
	 */
	const runRebaseStep = useCallback(async (action: TaskRebaseAction, request: () => Promise<TaskRebaseOutcome>) => {
		const taskId = task.id;
		setRebaseAction({ taskId, action });
		try {
			const outcome = await request();
			if (outcome.kind === "rebased" || outcome.kind === "aborted") {
				setRebaseProblemEntry(null);
				if (outcome.kind === "rebased") posthog.capture("task_rebased", { via_agent: false });
			} else {
				setRebaseProblemEntry({ taskId, problem: outcome });
			}
		} catch (err) {
			setRebaseProblemEntry({ taskId, problem: { kind: "error", error: String(err) } });
		} finally {
			setRebaseAction(null);
		}
		try {
			applyStatus(cacheKey, await requestBranchStatus({
				taskId,
				projectId: project.id,
				compareRef: compareRef || undefined,
				refresh: true,
			}, BRANCH_STATUS_REFRESH_TIMEOUT_MS));
		} catch {
			// The next poll catches up; the outcome above already told the user.
		}
	}, [applyStatus, cacheKey, compareRef, project.id, task.id]);

	const startDirectRebase = useCallback(() => runRebaseStep("rebase", () => api.request.rebaseTask({
		taskId: task.id,
		projectId: project.id,
		compareRef: compareRef || undefined,
	})), [compareRef, project.id, runRebaseStep, task.id]);

	const handleRebase = useCallback(async () => {
		if (rebasing) {
			return;
		}
		// A paused rebase is always answered by the direct path: it hands the pause
		// back untouched, so the user can continue or abort it.
		const requiresAgent = !branchStatus?.rebasePaused
			&& !!(branchStatus && branchStatus.behind > 0 && !branchStatus.canRebase);
		if (!requiresAgent) {
			await startDirectRebase();
			return;
		}

		// Conflicting rebase (behind but can't apply cleanly) → hand it off to the
		// agent in the task terminal, mirroring the Create-PR handoff.
		setRebaseAction({ taskId: task.id, action: "rebase" });
		try {
			const { delivery } = await api.request.rebaseTaskViaAgent({
				taskId: task.id,
				projectId: project.id,
				compareRef: compareRef || undefined,
			});
			// Three verdicts, three messages. "unconfirmed" may well have landed, so it
			// is neither the success line nor the "no terminal" error.
			if (delivery.status === "delivered") {
				toast.info(t("infoPanel.rebaseAgentStarted"), { taskId: task.id });
			} else if (delivery.status === "unconfirmed") {
				toast.info(t("infoPanel.rebaseAgentUnconfirmed"), { taskId: task.id });
			} else if (delivery.status === "not-delivered" && delivery.reason !== "input-occupied") {
				// Nobody to hand the conflicts to (a chat with no terminal, a dead pane): offer the
				// direct rebase, which pauses on them for Continue / Abort, rather than a dead end.
				setRebaseProblemEntry({ taskId: task.id, problem: { kind: "agent-unavailable" } });
			} else if (delivery.status !== "held") {
				toast.error(t(undeliveredMessageKey(delivery, "infoPanel.rebaseAgentNoPane")), { taskId: task.id });
			}
			if (delivery.status !== "not-delivered") {
				posthog.capture("task_rebased", { via_agent: true });
			}
		} catch (err) {
			toast.error(t("infoPanel.rebaseFailed", { error: String(err) }), { taskId: task.id });
		}
		setRebaseAction(null);
	}, [branchStatus, compareRef, project.id, rebasing, startDirectRebase, task.id, t]);

	const resolveRebase = useCallback((action: "continue" | "abort") => {
		if (rebasing || rebaseProblem?.kind !== "paused") return;
		const pausedRebase = rebaseProblem.pausedRebase;
		void runRebaseStep(action, () => api.request.resolveTaskRebase({ taskId: task.id, projectId: project.id, action, pausedRebase }));
	}, [project.id, rebaseProblem, rebasing, runRebaseStep, task.id]);
	const continueRebase = useCallback(() => resolveRebase("continue"), [resolveRebase]);
	const abortRebase = useCallback(() => resolveRebase("abort"), [resolveRebase]);
	const dismissRebaseProblem = useCallback(() => setRebaseProblemEntry(null), []);

	// Commit is always an agent handoff — it picks what to stage and writes the
	// message (issue #271), so there is no direct-git counterpart like rebase has.
	const handleCommit = useCallback(async () => {
		if (committing) {
			return;
		}

		setCommitting(true);
		try {
			const { delivery } = await api.request.commitTaskViaAgent({
				taskId: task.id,
				projectId: project.id,
			});
			if (delivery.status === "delivered") {
				toast.info(t("infoPanel.commitAgentStarted"), { taskId: task.id });
				posthog.capture("task_commit_requested");
			} else if (delivery.status === "unconfirmed") {
				toast.info(t("infoPanel.commitAgentUnconfirmed"), { taskId: task.id });
			} else if (delivery.status === "held") {
				posthog.capture("task_commit_requested");
			} else {
				toast.error(t(undeliveredMessageKey(delivery, "infoPanel.commitAgentNoPane")), { taskId: task.id });
			}
		} catch (err) {
			toast.error(t("infoPanel.commitFailed", { error: String(err) }), { taskId: task.id });
		}
		setCommitting(false);
	}, [committing, project.id, task.id, t]);

	// An open PR for this branch is what the button is about: Merge means "merge
	// that PR on GitHub", not "squash it into my local base and push". Both UIs read
	// this one value, so the label, the confirm and the command cannot disagree.
	const mergeRoute: MergeRoute = isLivePullRequest(branchStatus?.prNumber, [
		branchStatus && { number: branchStatus.prNumber, state: branchStatus.prState },
		task.prStatusCache && { number: task.prStatusCache.number, state: task.prStatusCache.mergeState?.state },
	]) ? "pull-request" : "local-squash";
	// The local squash commits in the project folder, which a gitless project's
	// other tasks share; only a pull request may land an own-worktree task there.
	const localMergeBlocked = mergeRoute === "local-squash" && !hasGitWorkflow(project);

	/**
	 * Two routes, two confirmations. Merging the PR is not destructive — GitHub
	 * still applies branch protection, reviews and CI — so it is confirmed plainly.
	 * The local squash pushes the base branch straight to origin, which bypasses all
	 * of that, and keeps the danger styling.
	 */
	const handleMerge = useCallback(async () => {
		if (merging) {
			return;
		}

		const baseBranch = resolveTaskCompareBaseBranch(task, project);
		if (mergeRoute === "pull-request") {
			const pr = String(branchStatus?.prNumber ?? "");
			const ok = await confirm({
				title: t("infoPanel.mergePrConfirm", { pr }),
				message: t("infoPanel.mergePrConfirmMessage", { pr, branch: baseBranch }),
				confirmLabel: t("infoPanel.mergePr"),
			});
			if (!ok) return;
		} else if (branchStatus?.hasRemote) {
			const ok = await confirm({
				title: t("infoPanel.mergePushConfirm", { branch: baseBranch }),
				message: t("infoPanel.mergePushConfirmMessage", { branch: baseBranch }),
				confirmLabel: t("infoPanel.merge"),
				danger: true,
			});
			if (!ok) return;
		}

		setMerging(true);
		try {
			await api.request.mergeTask({
				taskId: task.id,
				projectId: project.id,
				expectRoute: mergeRoute,
				// The same ref the status line measured "behind" against, so the
				// server's rebase guard cannot check a different one.
				compareRef: compareRef || undefined,
			});
			posthog.capture("task_merged", { route: mergeRoute, pushed_base: !!branchStatus?.hasRemote });
		} catch (err) {
			toast.error(t("infoPanel.mergeFailed", { error: String(err) }), { taskId: task.id });
		}
		setMerging(false);
	}, [branchStatus, compareRef, mergeRoute, merging, project, task, t]);

	// `remoteAhead > 0` means origin/<branch> holds commits HEAD does not, so a
	// plain push is refused as non-fast-forward — almost always a rebase after a
	// push. The backend escalates to `--force-with-lease` on its own; the click is
	// confirmed here because it rewrites a published branch.
	const handlePush = useCallback(async () => {
		if (pushing) {
			return;
		}

		const diverged = branchStatus && branchStatus.hasRemote ? branchStatus.remoteAhead : 0;
		if (diverged > 0) {
			const branch = task.branchName ?? "";
			const ok = await confirm({
				title: t("infoPanel.forcePushConfirm"),
				message: t.plural("infoPanel.forcePushConfirmMessage", diverged, { branch }),
				confirmLabel: t("infoPanel.forcePush"),
				danger: true,
			});
			if (!ok) return;
		}

		setPushing(true);
		try {
			await api.request.pushTask({
				taskId: task.id,
				projectId: project.id,
			});
			posthog.capture("task_pushed", { forced: diverged > 0 });
		} catch (err) {
			toast.error(t("infoPanel.pushFailed", { error: String(err) }), { taskId: task.id });
		}
		setPushing(false);
	}, [branchStatus, project.id, pushing, task.branchName, task.id, t]);

	const handleOpenPR = useCallback(() => {
		if (branchStatus?.prUrl) {
			window.open(branchStatus.prUrl, "_blank");
		}
	}, [branchStatus?.prUrl]);

	/**
	 * The status was measured against the old compare ref, so it does not carry
	 * over: the cache is keyed by ref too, and the new key shows this ref's last
	 * known numbers (or the loading state) until the refetch lands.
	 */
	function selectCompareRef(nextCompareRef: string) {
		setCompareRefChoice({ taskId: task.id, defaultRef: defaultCompareRef, ref: nextCompareRef });
	}

	return {
		baseBranch,
		branchStatus,
		prStatus,
		compareRef,
		committing,
		creatingPR,
		// `compareRef` is "" when the server owns the choice. Name the project's
		// resolved ref, and the local base branch when even that is unknown —
		// never `origin/<base>`, which is a guess that a remoteless repo turns
		// into a label for a ref that does not exist.
		displayRef: compareRef || project.defaultCompareRef || baseBranch,
		handleCommit,
		handleCreatePR,
		handleMerge,
		handleOpenPR,
		handlePush,
		handleRebase,
		handleRefreshStatus,
		refreshStatusQuietly,
		localMergeBlocked,
		merging,
		mergeRoute,
		pushing,
		rebasing,
		rebaseBusy,
		rebaseProblem,
		startDirectRebase,
		continueRebase,
		abortRebase,
		dismissRebaseProblem,
		refreshingStatus,
		selectCompareRef,
		statusError,
		statusLoading: canShowStatus && !branchStatus && !statusError,
	};
}

/**
 * Everything `useTaskBranchStatus` returns — status data plus the git action
 * handlers. The task header owns the single instance and shares it through its
 * scope with the Git bar's items and the narrow sheet (`task-header/scope.tsx`).
 */
export type TaskBranchStatusController = ReturnType<typeof useTaskBranchStatus>;
