import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Project, Task, TaskDiffResponse } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { waitForTicks } from "../../test-utils/wait-for-ticks";
import { _resetReviewDrafts } from "../../review/review-drafts";
import TaskDiffViewer from "../TaskDiffViewer";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getTaskDiff: vi.fn(),
			getGlobalSettings: vi.fn(),
			getTaskPrComments: vi.fn(),
			sendAgentMessageNow: vi.fn(),
			addReviewComment: vi.fn().mockResolvedValue(undefined),
			updateReviewComment: vi.fn().mockResolvedValue(undefined),
			deleteReviewComment: vi.fn().mockResolvedValue(undefined),
			markReviewCommentsSent: vi.fn().mockResolvedValue(undefined),
			resolveReviewComment: vi.fn().mockResolvedValue(undefined),
			reopenReviewComment: vi.fn().mockResolvedValue(undefined),
			replyReviewComment: vi.fn().mockResolvedValue(undefined),
			clearTaskReview: vi.fn().mockResolvedValue(undefined),
			importReviewComments: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

const mockSearchHooks = vi.hoisted(() => ({
	/** Mock line indexes the diff library reports as folded away. */
	hiddenLineIndexes: new Set<number>(),
	onAllExpand: vi.fn(),
}));

vi.mock("@git-diff-view/react", async () => {
	const React = await import("react");
	const SplitSide = {
		old: 0,
		new: 1,
	} as const;

	type MockDiffLine = {
		key: string;
		side: "old" | "new";
		text: string;
	};

	return {
		DiffView: ({
			diffViewMode,
			diffViewTheme,
			diffFile,
			diffViewAddWidget,
			diffViewHighlight,
			renderWidgetLine,
			renderExtendLine,
			extendData,
			onCreateUseWidgetHook,
		}: {
			diffViewMode: number;
			diffViewTheme: "dark" | "light";
			diffFile?: { __mockLines?: MockDiffLine[] };
			diffViewAddWidget?: boolean;
			diffViewHighlight?: boolean;
			renderWidgetLine?: (props: { lineNumber: number; side: number; onClose: () => void; diffFile: object }) => React.ReactNode;
			renderExtendLine?: (props: { lineNumber: number; side: number; data?: unknown; onUpdate: () => void; diffFile: object }) => React.ReactNode;
			extendData?: {
				oldFile?: Record<string, { data: unknown }>;
				newFile?: Record<string, { data: unknown }>;
			};
			onCreateUseWidgetHook?: (hook: { getReadonlyState: () => { setWidget: (arg: { side?: number; lineNumber?: number }) => void } }) => void;
		}) => {
			const [widget, setWidget] = React.useState<{ lineNumber: number; side: number } | null>(null);
			const [nextWidgetLineNumber, setNextWidgetLineNumber] = React.useState(1);
			const [storedRenderExtendLine, setStoredRenderExtendLine] = React.useState<typeof renderExtendLine>(
				() => renderExtendLine,
			);

			// The real library publishes a new slot renderer from an effect. Keeping
			// that delay here catches controlled inputs whose caret gets reset when
			// the external slot store applies the next value.
			React.useEffect(() => {
				setStoredRenderExtendLine(() => renderExtendLine);
			}, [renderExtendLine]);

			// Mirror the library's onCreateUseWidgetHook so production code can open
			// the composer programmatically (used by drag-to-select range commenting).
			React.useEffect(() => {
				onCreateUseWidgetHook?.({
					getReadonlyState: () => ({
						setWidget: ({ side, lineNumber }) => {
							if (typeof lineNumber === "number") {
								setWidget({ lineNumber, side: side ?? SplitSide.new });
							}
						},
					}),
				});
			}, [onCreateUseWidgetHook]);
			const threadEntries = [
				...Object.entries(extendData?.oldFile ?? {}).map(([lineNumber, entry]) => ({
					key: `old-${lineNumber}`,
					lineNumber: Number(lineNumber),
					side: SplitSide.old,
					data: entry.data,
				})),
				...Object.entries(extendData?.newFile ?? {}).map(([lineNumber, entry]) => ({
					key: `new-${lineNumber}`,
					lineNumber: Number(lineNumber),
					side: SplitSide.new,
					data: entry.data,
				})),
			];

			return (
				<div className="diff-table-scroll-container overflow-x-auto" data-testid="mock-diff-scroll">
					<div data-testid="mock-diff" data-diff-highlight={diffViewHighlight ? "1" : "0"}>
						mode:{diffViewMode} theme:{diffViewTheme}
						<div className="space-y-1">
							{(() => {
								let oldNum = 0;
								let newNum = 0;
								// Mirror both real gutter layouts: split uses `.diff-line-{old,new}-num`
								// with `[data-line-num]`; unified uses a single `.diff-line-num` cell
								// with `[data-line-old-num]`/`[data-line-new-num]` spans.
								const unified = diffViewMode === 4;
								return diffFile?.__mockLines?.map((line, index) => {
									const lineNumber = line.side === "old" ? (oldNum += 1) : (newNum += 1);
									return (
										<div key={line.key} data-line={index + 1} data-side={line.side} className="diff-line">
											{unified ? (
												<div className="diff-line-num">
													{line.side === "old"
														? <span data-line-old-num={lineNumber}>{lineNumber}</span>
														: <span data-line-new-num={lineNumber}>{lineNumber}</span>}
												</div>
											) : (
												<div className={line.side === "old" ? "diff-line-old-num" : "diff-line-new-num"}>
													<span data-line-num={lineNumber}>{lineNumber}</span>
												</div>
											)}
											<div className={line.side === "old" ? "diff-line-old-content" : "diff-line-new-content"}>
												<span data-testid="mock-search-line-content">{line.text}</span>
											</div>
										</div>
									);
								});
							})()}
						</div>
						{diffViewAddWidget && (
							<button
								type="button"
								aria-label="Open inline comment composer"
								onClick={() => {
									setWidget({ lineNumber: nextWidgetLineNumber, side: SplitSide.new });
									setNextWidgetLineNumber((current) => current + 1);
								}}
							>
								+
							</button>
						)}
						{widget && renderWidgetLine && (
							<div data-testid="mock-widget">
								{renderWidgetLine({
									diffFile: {},
									side: widget.side,
									lineNumber: widget.lineNumber,
									onClose: () => setWidget(null),
								})}
							</div>
						)}
						{threadEntries.map((entry) => (
							<React.Fragment key={entry.key}>
								<div data-testid="mock-extend">
									{storedRenderExtendLine?.({
										diffFile: {},
										side: entry.side,
										lineNumber: entry.lineNumber,
										data: entry.data,
										onUpdate: () => {},
									})}
								</div>
								{diffViewMode === 3 && (
									<div data-testid="mock-empty-extend-counterpart">
										{storedRenderExtendLine?.({
											diffFile: {},
											side: entry.side === SplitSide.old ? SplitSide.new : SplitSide.old,
											lineNumber: entry.lineNumber,
											data: undefined,
											onUpdate: () => {},
										})}
									</div>
								)}
							</React.Fragment>
						))}
					</div>
				</div>
			);
		},
		DiffModeEnum: {
			Split: 3,
			Unified: 4,
		},
		SplitSide,
		DiffFile: class {
			__mockLines: MockDiffLine[];

			constructor(
				_oldFileName: string,
				oldFileContent: string,
				_newFileName: string,
				newFileContent: string,
			) {
				this.__mockLines = [
					...oldFileContent.split("\n").filter(Boolean).map((text, index) => ({
						key: `old-${index}`,
						side: "old" as const,
						text,
					})),
					...newFileContent.split("\n").filter(Boolean).map((text, index) => ({
						key: `new-${index}`,
						side: "new" as const,
						text,
					})),
				];
			}

			initTheme() {}
			initRaw() {}
			initSyntax() {}
			buildSplitDiffLines() {}
			buildUnifiedDiffLines() {}
			onAllExpand() {}

		__lineIndexBySide(lineNumber: number, side: number): number {
			const sideName = side === 0 ? "old" : "new";
			let count = 0;
			for (let i = 0; i < this.__mockLines.length; i++) {
				if (this.__mockLines[i].side === sideName) {
					count += 1;
					if (count === lineNumber) return i;
				}
			}
			return -1;
		}

		getUnifiedLineIndexByLineNumber(lineNumber: number, side: number) {
			return this.__lineIndexBySide(lineNumber, side);
		}

		getUnifiedLine(_index: number) {
			return { isHidden: false };
		}

		getSplitLineIndexByLineNumber(lineNumber: number, side: number) {
			return this.__lineIndexBySide(lineNumber, side);
		}

		getSplitLeftLine(_index: number) {
			return { isHidden: false };
		}

		getSplitRightLine(_index: number) {
			return { isHidden: false };
		}
		},
	};
});

vi.mock("@git-diff-view/file", () => ({
	generateDiffFile: (
		_oldFileName: string,
		oldFileContent: string,
		_newFileName: string,
		newFileContent: string,
	) => ({
		__mockLines: [
			...oldFileContent.split("\n").filter(Boolean).map((text, index) => ({
				key: `old-${index}`,
				side: "old" as const,
				text,
			})),
			...newFileContent.split("\n").filter(Boolean).map((text, index) => ({
				key: `new-${index}`,
				side: "new" as const,
				text,
			})),
		],
		initTheme() {},
		initRaw() {},
		initSyntax() {},
		buildSplitDiffLines() {},
		buildUnifiedDiffLines() {},
		getUnifiedLineIndexByLineNumber(this: { __mockLines: Array<{ side: string }> }, lineNumber: number, side: number) {
			const sideName = side === 0 ? "old" : "new";
			let count = 0;
			for (let i = 0; i < this.__mockLines.length; i++) {
				if (this.__mockLines[i].side === sideName) {
					count += 1;
					if (count === lineNumber) return i;
				}
			}
			return -1;
		},
		getUnifiedLine(index: number) {
			return { isHidden: mockSearchHooks.hiddenLineIndexes.has(index) };
		},
		getSplitLineIndexByLineNumber(this: { __mockLines: Array<{ side: string }> }, lineNumber: number, side: number) {
			const sideName = side === 0 ? "old" : "new";
			let count = 0;
			for (let i = 0; i < this.__mockLines.length; i++) {
				if (this.__mockLines[i].side === sideName) {
					count += 1;
					if (count === lineNumber) return i;
				}
			}
			return -1;
		},
		getSplitLeftLine(index: number) {
			return { isHidden: mockSearchHooks.hiddenLineIndexes.has(index) };
		},
		getSplitRightLine(index: number) {
			return { isHidden: mockSearchHooks.hiddenLineIndexes.has(index) };
		},
		onAllExpand: (mode: "split" | "unified") => mockSearchHooks.onAllExpand(mode),
	}),
}));

const mockSetMaxLineToIgnoreSyntax = vi.fn();
vi.mock("@git-diff-view/core", () => ({
	highlighter: {
		setMaxLineToIgnoreSyntax: (value: number) => mockSetMaxLineToIgnoreSyntax(value),
	},
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";

/** Strip the per-comment id and the CLI footer so an assertion can spell out the stable body. */
function normalizeReviewXml(text: string): string {
	return text
		.replace(/<review id="[^"]*">/g, "<review>")
		.split("\n")
		.filter((line) => !line.startsWith("When a comment is handled run"))
		.join("\n");
}

/** Fills a text field in one input event; per-keystroke typing re-renders the whole viewer per char. */
async function fillText(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string): Promise<void> {
	await user.click(field);
	await user.paste(text);
}

function lastClipboardText(writeText: ReturnType<typeof vi.fn>): string {
	const calls = writeText.mock.calls;
	return String(calls[calls.length - 1]?.[0] ?? "");
}

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
	ConfirmHost: () => null,
}));

const project: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const task: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Task",
	description: "",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/wt/t1",
	branchName: "dev3/task-t1",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-06-15T10:30:00Z",
	updatedAt: "2025-06-15T12:00:00Z",
};

const diffPayload: TaskDiffResponse = {
	mode: "branch",
	compareRef: "origin/main",
	compareLabel: "origin/main",
	fallbackReason: null,
	recentCount: null,
	summary: {
		files: 3,
		insertions: 5,
		deletions: 1,
	},
	files: [
		{
			id: "src/app.ts",
			status: "modified",
			displayPath: "src/app.ts",
			oldPath: "src/app.ts",
			newPath: "src/app.ts",
			oldContent: "const a = \"one\";\n",
			newContent: "const a = \"two\";\nconst b = 3;\n",
			hunks: ["diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1,2 @@\n-const a = \"one\";\n+const a = \"two\";\n+const b = 3;\n"],
			insertions: 2,
			deletions: 1,
		},
		{
			id: "src/utils/format.ts",
			status: "added",
			displayPath: "src/utils/format.ts",
			oldPath: null,
			newPath: "src/utils/format.ts",
			oldContent: "",
			newContent: "export const ok = true;\n",
			hunks: ["diff --git a/src/utils/format.ts b/src/utils/format.ts\n@@ -0,0 +1 @@\n+export const ok = true;\n"],
			insertions: 1,
			deletions: 0,
		},
		{
			id: "zzz/readme.md",
			status: "modified",
			displayPath: "zzz/readme.md",
			oldPath: "zzz/readme.md",
			newPath: "zzz/readme.md",
			oldContent: "old\n",
			newContent: "new\n",
			hunks: ["diff --git a/zzz/readme.md b/zzz/readme.md\n@@ -1 +1 @@\n-old\n+new\n"],
			insertions: 1,
			deletions: 1,
		},
	],
	skippedFiles: [],
};

function singleFilePayload(newContent: string, hunk: string, oldContent = "base\n"): TaskDiffResponse {
	return {
		mode: "branch",
		compareRef: "origin/main",
		compareLabel: "origin/main",
		fallbackReason: null,
		recentCount: null,
		summary: {
			files: 1,
			insertions: 1,
			deletions: 1,
		},
		files: [
			{
				id: "src/app.ts",
				status: "modified",
				displayPath: "src/app.ts",
				oldPath: "src/app.ts",
				newPath: "src/app.ts",
				oldContent,
				newContent,
				hunks: [hunk],
				insertions: 1,
				deletions: 1,
			},
		],
		skippedFiles: [],
	};
}

describe("TaskDiffViewer", () => {
	let scrollIntoViewMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		_resetReviewDrafts();
		vi.clearAllMocks();
		vi.mocked(api.request.getTaskDiff).mockImplementation(async ({ mode }) => ({
			...diffPayload,
			mode,
			compareRef: mode === "uncommitted" ? null : "origin/main",
			compareLabel: mode === "uncommitted" ? "Working tree" : "origin/main",
		}));
		vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		});
		localStorage.clear();
		// Most cases here assert against every fixture file, so they opt into
		// tests being included — the shipped default excludes them.
		localStorage.setItem("dev3-diff-include-tests-v1", "1");
		document.documentElement.dataset.theme = "dark";
		// Lock the screen width to a wide external-monitor size so the "auto"
		// default deterministically resolves to "split". Individual tests can
		// override this when they need to exercise the narrow-screen branch.
		Object.defineProperty(window.screen, "availWidth", {
			configurable: true,
			value: 2560,
		});
		scrollIntoViewMock = vi.fn(function(this: HTMLElement) {
		});
		Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
			configurable: true,
			value: scrollIntoViewMock,
		});
	});

	it("opens diff search on Cmd+F, jumps to the matching line and highlights the found text", async () => {
		const user = userEvent.setup();

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		await user.keyboard("{Meta>}f{/Meta}");

		expect(screen.getByPlaceholderText("Search diff...")).toHaveFocus();
		await user.type(screen.getByPlaceholderText("Search diff..."), "ok");

		await waitFor(() => {
			expect(screen.getByText("1 / 1")).toBeInTheDocument();
		});
		await waitFor(() => {
			expect(scrollIntoViewMock).toHaveBeenCalled();
		});
		expect(document.querySelectorAll(".dev3-diff-search-match-line").length).toBeGreaterThan(0);
		expect(document.querySelector(".dev3-diff-search-current-line")).not.toBeNull();
	});

	it("switches diff source modes inside the viewer", async () => {
		const user = userEvent.setup();

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		await user.click(screen.getByRole("button", { name: "Unpushed" }));

		await waitFor(() => {
			expect(vi.mocked(api.request.getTaskDiff)).toHaveBeenLastCalledWith(expect.objectContaining({
				mode: "unpushed",
			}));
		});

		await user.click(screen.getByRole("button", { name: "Uncommitted" }));

		await waitFor(() => {
			expect(vi.mocked(api.request.getTaskDiff)).toHaveBeenLastCalledWith(expect.objectContaining({
				mode: "uncommitted",
			}));
		});
	});

	it("persists read state for the same unchanged file across reopen", async () => {
		const user = userEvent.setup();
		const view = render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		await user.click(screen.getByRole("checkbox", { name: /mark src\/app\.ts as read/i }));

		view.unmount();

		await act(async () => {
			render(
				<I18nProvider>
					<TaskDiffViewer
						task={task}
						project={project}
						request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
						onBack={vi.fn()}
					/>
				</I18nProvider>,
			);
		});

		await waitForTicks(() => {
			expect(screen.getByRole("checkbox", { name: /mark src\/app\.ts as read/i })).toBeChecked();
			expect(within(document.querySelector('[data-file-id="src/app.ts"]') as HTMLElement).getByTestId("diff-file-header-path")).toHaveClass("line-through");
			expect(screen.queryAllByTestId("mock-diff")).toHaveLength(1);
		});
	});

	it("does not reuse read state when file content changes behind the same hunk", async () => {
		const user = userEvent.setup();
		const stableHunk = "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-old value\n+new value\n";
		vi.mocked(api.request.getTaskDiff)
			.mockResolvedValueOnce(singleFilePayload("new value\ncontext one\n", stableHunk, "old value\ncontext one\n"))
			.mockResolvedValueOnce(singleFilePayload("new value\ncontext two\n", stableHunk, "old value\ncontext two\n"));

		const view = render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByText("context one");
		await user.click(screen.getByRole("checkbox", { name: /mark src\/app\.ts as read/i }));
		await waitFor(() => {
			expect(screen.queryAllByText("context one")).toHaveLength(0);
		});

		view.unmount();

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await waitFor(() => {
			expect(screen.getByRole("checkbox", { name: /mark src\/app\.ts as read/i })).not.toBeChecked();
		});
		expect((await screen.findAllByText("context two")).length).toBeGreaterThan(0);
	});

	it("refetches when the same diff request is opened again", async () => {
		const firstHunk = "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-base\n+commit one\n";
		const secondHunk = "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-base\n+commit two\n";
		vi.mocked(api.request.getTaskDiff)
			.mockResolvedValueOnce(singleFilePayload("commit one\n", firstHunk))
			.mockResolvedValueOnce(singleFilePayload("commit two\n", secondHunk));

		const { rerender } = render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findByText("commit one");
		expect(vi.mocked(api.request.getTaskDiff)).toHaveBeenCalledTimes(1);

		rerender(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await waitFor(() => {
			expect(vi.mocked(api.request.getTaskDiff)).toHaveBeenCalledTimes(2);
		});
		await screen.findByText("commit two");
		expect(screen.queryByText("commit one")).not.toBeInTheDocument();
	});

	it("keeps a comment being written with its own task when the same file of another task comes on screen", async () => {
		const user = userEvent.setup();
		const view = (shown: Task) => (
			<I18nProvider>
				<TaskDiffViewer task={shown} project={project} request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }} onBack={vi.fn()} />
			</I18nProvider>
		);
		const box = () => screen.queryByPlaceholderText<HTMLTextAreaElement>("Leave a comment...")?.value;
		const open = async () => {
			await screen.findAllByTestId("mock-diff");
			await user.click(within(document.querySelector('[data-file-id="src/app.ts"]') as HTMLElement).getByRole("button", { name: "Open inline comment composer" }));
		};
		const other = { ...task, id: "another-task" };
		const { rerender } = render(view(task));
		await open();
		await fillText(user, screen.getByPlaceholderText("Leave a comment..."), "for the first task");
		rerender(view(other));
		await waitFor(() => expect(box()).toBeUndefined());
		await open();
		expect(box()).toBe("");
		await fillText(user, screen.getByPlaceholderText("Leave a comment..."), "for the other task");
		rerender(view(task));
		await waitFor(() => expect(box()).toBe("for the first task"));
		rerender(view(other));
		await waitFor(() => expect(box()).toBe("for the other task"));
	});

	it("manages inline review comments from the sidebar and copies compact xml", async () => {
		const user = userEvent.setup();
		const writeText = vi.fn().mockResolvedValue(undefined);
		const longComment = 'Watch this branch edge case with "Show diff" label in the Russian locale. '.repeat(4).trim();
		const truncatedPreview = `${longComment.slice(0, 100)}...`;
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		vi.mocked(api.request.sendAgentMessageNow).mockResolvedValue(undefined as never);

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		const appSection = document.querySelector('[data-file-id="src/app.ts"]') as HTMLElement;
		// Empty review: the export cluster is a bare title line, no buttons at all.
		expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
		expect(screen.queryByTestId("review-export-count")).not.toBeInTheDocument();
		await user.click(within(appSection).getByRole("button", { name: "Open inline comment composer" }));
		expect(screen.getByTestId("mock-widget").querySelector(".dev3-inline-comment--composer")).not.toBeNull();

		await fillText(user,
			screen.getByPlaceholderText("Leave a comment..."),
			longComment,
		);
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		expect(screen.queryByPlaceholderText("Leave a comment...")).not.toBeInTheDocument();
		expect(screen.getByText(longComment)).toBeInTheDocument();
		expect(screen.getByText("New line 1")).toBeInTheDocument();
		expect(document.querySelector(".dev3-inline-comment--thread")).not.toBeNull();
		expect(screen.queryByTestId("review-export-xml")).not.toBeInTheDocument();
		expect(screen.getByText("Comment 1/1")).toBeInTheDocument();
		expect(screen.getByText(truncatedPreview)).toBeInTheDocument();
		expect(screen.getByTestId("review-export-list")).toHaveClass("max-h-64", "overflow-y-auto");
		expect(screen.getByRole("button", { name: "Copy" })).toHaveClass("h-7");
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();

		await user.click(screen.getByRole("button", { name: "Comment 1/1" }));
		await waitFor(() => {
			expect(scrollIntoViewMock).toHaveBeenCalled();
		});

		await user.click(screen.getByRole("button", { name: "Copy" }));
		expect(lastClipboardText(writeText)).toMatch(/<review id="[0-9a-f-]{36}">/);
		expect(lastClipboardText(writeText)).toContain("dev3 review resolve <id>");
		expect(normalizeReviewXml(lastClipboardText(writeText))).toBe([
			"<reviews>",
			"<review>",
			"<file src=\"src/app.ts\" line=1>",
			"-const a = \"one\";",
			"+const a = \"two\";",
			"</file>",
			`<comment>${longComment}</comment>`,
			"</review>",
			"</reviews>",
			"---",
			"Above my comments about code changes, read them carefully and process all of them.",
		].join("\n"));
		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

		const inlineThread = screen.getByTestId("inline-comment-thread");
		await user.click(within(inlineThread).getByRole("button", { name: "Edit comment" }));
		const sidebarEditor = screen.getByDisplayValue(longComment);
		await user.clear(sidebarEditor);
		await fillText(user,sidebarEditor, "Rename this callback.");
		await user.click(screen.getByRole("button", { name: "Save comment" }));

		expect(screen.getAllByText("Rename this callback.").length).toBeGreaterThanOrEqual(1);
		expect(screen.queryByText(truncatedPreview)).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Copy" }));
		expect(normalizeReviewXml(lastClipboardText(writeText))).toBe([
			"<reviews>",
			"<review>",
			"<file src=\"src/app.ts\" line=1>",
			"-const a = \"one\";",
			"+const a = \"two\";",
			"</file>",
			"<comment>Rename this callback.</comment>",
			"</review>",
			"</reviews>",
			"---",
			"Above my comments about code changes, read them carefully and process all of them.",
		].join("\n"));

		await user.click(within(screen.getByTestId("inline-comment-thread")).getByRole("button", { name: "Delete comment" }));
		expect(screen.queryByText("Comment 1/1")).not.toBeInTheDocument();
		expect(screen.queryByText("Rename this callback.")).not.toBeInTheDocument();
	});

	it("sends one inline comment on its own and keeps it out of the batch payload", async () => {
		const user = userEvent.setup();
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		vi.mocked(api.request.sendAgentMessageNow).mockResolvedValue(undefined as never);

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		const appSection = document.querySelector('[data-file-id="src/app.ts"]') as HTMLElement;
		await user.click(within(appSection).getByRole("button", { name: "Open inline comment composer" }));
		await fillText(user,screen.getByPlaceholderText("Leave a comment..."), "Rename this callback.");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		const thread = screen.getByTestId("inline-comment-thread");
		await user.click(within(thread).getByTestId("inline-comment-send"));

		await waitFor(() => {
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
		});
		const { text, taskId } = vi.mocked(api.request.sendAgentMessageNow).mock.calls[0][0];
		expect(taskId).toBe("t1");
		expect(text).toContain('<file src="src/app.ts" line=1>');
		expect(text).toContain("<comment>Rename this callback.</comment>");

		// Sent once: marked in the thread and in the export card, and the batch is empty again.
		await waitFor(() => {
			expect(within(screen.getByTestId("inline-comment-thread")).getByTestId("inline-comment-send")).toHaveTextContent("Sent");
		});
		expect(screen.getByTestId("review-export-sent-marker")).toHaveTextContent("Sent");
		expect(screen.getByTestId("review-export-sent-count")).toHaveTextContent("1 sent");
		expect(screen.getByTestId("review-export-item-sent")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();

		// Editing revives it: the new text must be deliverable again.
		await user.click(within(screen.getByTestId("inline-comment-thread")).getByRole("button", { name: "Edit comment" }));
		const editor = screen.getByDisplayValue("Rename this callback.");
		await user.clear(editor);
		await fillText(user,editor, "Rename it to handleSubmit.");
		await user.click(screen.getByRole("button", { name: "Save comment" }));

		expect(screen.queryByTestId("review-export-sent-marker")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		await user.click(screen.getByRole("button", { name: "Copy" }));
		expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("<comment>Rename it to handleSubmit.</comment>"));
	});

	it("sends a comment once while its send runs, also after the diff is reopened, and offers text edited meanwhile again", async () => {
		const user = userEvent.setup();
		let release: () => void = () => {};
		vi.mocked(api.request.sendAgentMessageNow).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(undefined as never); }) as never);
		vi.mocked(api.request.sendAgentMessageNow).mockResolvedValue(undefined as never);
		const anchor = { kind: "diff-line", fileId: "src/app.ts", filePath: "src/app.ts", side: "newFile", startLine: 1, endLine: 1 } as const;
		const stored: Task = { ...task, review: [{ id: "racing", body: "old text", createdAt: "2026-12-29T10:00:00.000Z", anchor }] };
		const viewer = () => (
			<I18nProvider>
				<TaskDiffViewer task={stored} project={project} request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }} onBack={vi.fn()} />
			</I18nProvider>
		);
		const first = render(viewer());
		await user.click(await screen.findByTestId("inline-comment-send"));
		await user.click(screen.getByTestId("review-send-button"));
		first.unmount();
		render(viewer());
		await user.click(await screen.findByTestId("inline-comment-send"));
		await user.click(screen.getByTestId("review-send-button"));
		expect(api.request.sendAgentMessageNow).toHaveBeenCalledTimes(1);

		await user.click(screen.getByRole("button", { name: "Edit comment" }));
		const editor = screen.getByDisplayValue("old text");
		await user.clear(editor);
		await fillText(user, editor, "new text");
		await user.click(screen.getByRole("button", { name: "Save comment" }));
		await act(async () => release());

		await user.click(screen.getByTestId("review-send-button"));
		expect(vi.mocked(api.request.sendAgentMessageNow).mock.calls.map(([{ text }]) => /<comment>(.*)<\/comment>/.exec(text)?.[1])).toEqual(["old text", "new text"]);
	});

	it("renders the review from the task record and edits it through one RPC per change", async () => {
		const user = userEvent.setup();
		const stored: Task = {
			...task,
			review: [{
				id: "kept",
				body: "from the record",
				createdAt: "2026-09-15T10:00:00.000Z",
				anchor: { kind: "diff-line", fileId: "src/app.ts", filePath: "src/app.ts", side: "newFile", startLine: 1, endLine: 1 },
			}],
		};

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={stored}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		expect(screen.getAllByText("from the record").length).toBeGreaterThan(0);
		expect(screen.getByText("Comment 1/1")).toBeInTheDocument();

		const inlineThread = screen.getByTestId("inline-comment-thread");
		await user.click(within(inlineThread).getByRole("button", { name: "Edit comment" }));
		const editor = screen.getByDisplayValue("from the record");
		await user.clear(editor);
		await fillText(user,editor, "edited");
		await user.click(screen.getByRole("button", { name: "Save comment" }));
		expect(api.request.updateReviewComment).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: "kept", body: "edited" });

		await user.click(within(screen.getByTestId("inline-comment-thread")).getByRole("button", { name: "Delete comment" }));
		expect(api.request.deleteReviewComment).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: "kept" });
		expect(screen.queryByText("Comment 1/1")).not.toBeInTheDocument();
	});

	describe("answering the agent inside a thread", () => {
		const awaitingTask = (overrides: Partial<NonNullable<Task["review"]>[number]> = {}): Task => ({
			...task,
			review: [{
				id: "ask",
				body: "Is get_redis_connection dead?",
				createdAt: "2026-10-16T09:00:00.000Z",
				sentAt: "2026-10-16T09:01:00.000Z",
				replies: [{ id: "r1", author: "agent", body: "Agreed. Details in chat, waiting for OK.", createdAt: "2026-10-16T09:05:00.000Z" }],
				anchor: { kind: "diff-line", fileId: "src/app.ts", filePath: "src/app.ts", side: "newFile", startLine: 1, endLine: 1 },
				...overrides,
			}],
		});
		const renderViewer = (stored: Task) => render(
			<I18nProvider>
				<TaskDiffViewer
					task={stored}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		it("sends the whole thread to this task's agent, then stores the reply — without resolving or re-marking", async () => {
			const user = userEvent.setup();
			let release: (value: { spilledPath: null }) => void = () => {};
			vi.mocked(api.request.sendAgentMessageNow).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }) as never);
			renderViewer(awaitingTask());
			await screen.findAllByTestId("mock-diff");

			await fillText(user,screen.getByRole("textbox", { name: "Reply to the agent…" }), "ok, go");
			await user.click(screen.getByTestId("inline-comment-reply-send"));
			await user.click(screen.getByTestId("inline-comment-reply-send"));
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
			expect(api.request.replyReviewComment).not.toHaveBeenCalled();

			const { text, taskId, projectId } = vi.mocked(api.request.sendAgentMessageNow).mock.calls[0][0];
			expect({ taskId, projectId }).toEqual({ taskId: "t1", projectId: "p1" });
			expect(text).toContain('<review id="ask">');
			expect(text).toContain('<file src="src/app.ts" line=1>');
			expect(text).toContain("<comment>Is get_redis_connection dead?</comment>");
			expect(text).toContain('<reply author="agent">Agreed. Details in chat, waiting for OK.</reply>');
			expect(text).toContain('<reply author="user">ok, go</reply>');

			await act(async () => release({ spilledPath: null }));
			await waitFor(() => {
				expect(api.request.replyReviewComment).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: "ask", body: "ok, go", author: "user" });
			});
			expect(api.request.resolveReviewComment).not.toHaveBeenCalled();
			expect(api.request.markReviewCommentsSent).not.toHaveBeenCalled();
			// The user now has the last word: the field stays, offering an addition instead of a reply.
			await waitFor(() => {
				expect(screen.getByRole("textbox", { name: "Add to this comment…" })).toHaveValue("");
			});
			expect(screen.getByTestId("inline-comment-reply-send")).toHaveAccessibleName("Add");
			expect(screen.getAllByTestId("inline-comment-reply")[1]).toHaveTextContent("ok, go");
		});

		it("keeps the draft and stores nothing when delivery is refused", async () => {
			const user = userEvent.setup();
			vi.mocked(api.request.sendAgentMessageNow).mockRejectedValueOnce(new Error("no live agent"));
			renderViewer(awaitingTask());
			await screen.findAllByTestId("mock-diff");

			const field = screen.getByRole("textbox", { name: "Reply to the agent…" });
			await fillText(user,field, "ok");
			await user.click(screen.getByTestId("inline-comment-reply-send"));
			await waitFor(() => {
				expect(api.request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
			});
			await waitFor(() => {
				expect(field).not.toHaveAttribute("readonly");
			});
			expect(field).toHaveValue("ok");
			expect(api.request.replyReviewComment).not.toHaveBeenCalled();
		});
	});

	it("imports a review this browser still holds from the old localStorage store, then drops the key", async () => {
		const reviewKey = "dev3-inline-diff-review-v1:t1";
		localStorage.setItem(reviewKey, JSON.stringify({
			savedAt: Date.now() - 60_000,
			comments: {
				"src/app.ts": {
					oldFile: {},
					newFile: { "1": { data: { comments: [{ id: "legacy-1", body: "carried over", createdAt: "2026-09-14T10:00:00.000Z", startLine: 1, endLine: 1, side: "newFile" }] } } },
				},
			},
		}));

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		await waitFor(() => {
			expect(api.request.importReviewComments).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				comments: [expect.objectContaining({
					id: "legacy-1",
					body: "carried over",
					anchor: { kind: "diff-line", fileId: "src/app.ts", filePath: "src/app.ts", side: "newFile", startLine: 1, endLine: 1 },
				})],
			});
		});
		await waitFor(() => expect(localStorage.getItem(reviewKey)).toBeNull());
		expect(screen.getAllByText("carried over").length).toBeGreaterThan(0);
	});

	it("keeps the old localStorage key when the import is refused, so the review is not lost", async () => {
		const reviewKey = "dev3-inline-diff-review-v1:t1";
		const stored = JSON.stringify({
			savedAt: Date.now() - 60_000,
			comments: {
				"src/app.ts": {
					oldFile: {},
					newFile: { "1": { data: { comments: [{ id: "legacy-1", body: "carried over", createdAt: "2026-09-14T10:00:00.000Z", startLine: 1, endLine: 1, side: "newFile" }] } } },
				},
			},
		});
		localStorage.setItem(reviewKey, stored);
		vi.mocked(api.request.importReviewComments).mockRejectedValueOnce(new Error("Task not found: t1"));

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findAllByTestId("mock-diff");
		await waitFor(() => expect(api.request.importReviewComments).toHaveBeenCalled());
		// The optimistic copy rolls back, so the browser copy is the only one left.
		await waitFor(() => expect(screen.queryAllByText("carried over")).toHaveLength(0));
		expect(localStorage.getItem(reviewKey)).toBe(stored);
	});

	it("Reset review clears comments through the task record after confirmation, and is hidden when empty", async () => {
		const user = userEvent.setup();
		const showConfirm = vi.mocked(confirm);

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		const diffs = await screen.findAllByTestId("mock-diff");
		// No comments yet → the Reset control must not be rendered.
		expect(screen.queryByTestId("review-reset-button")).not.toBeInTheDocument();

		await user.click(within(diffs[0]).getByRole("button", { name: "Open inline comment composer" }));
		await fillText(user,screen.getByPlaceholderText("Leave a comment..."), "kill me");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		await waitFor(() => {
			expect(api.request.addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
				taskId: "t1",
				projectId: "p1",
				comment: expect.objectContaining({ body: "kill me", anchor: expect.objectContaining({ kind: "diff-line", filePath: expect.any(String) }) }),
			}));
		});
		const resetButton = screen.getByTestId("review-reset-button");

		// Declining the confirm keeps the review intact.
		showConfirm.mockResolvedValueOnce(false);
		await user.click(resetButton);
		await waitFor(() => {
			expect(showConfirm).toHaveBeenCalledTimes(1);
		});
		expect(screen.getAllByText("kill me").length).toBeGreaterThan(0);
		expect(api.request.clearTaskReview).not.toHaveBeenCalled();

		// Confirming wipes the comments and removes the persisted entry.
		showConfirm.mockResolvedValueOnce(true);
		await user.click(resetButton);

		await waitFor(() => {
			expect(screen.queryAllByText("kill me")).toHaveLength(0);
		});
		expect(screen.queryByTestId("review-reset-button")).not.toBeInTheDocument();
		expect(api.request.clearTaskReview).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
	});

	it("keeps the review after a send — marked as sent on success, untouched on failure", async () => {
		const user = userEvent.setup();
		const showConfirm = vi.mocked(confirm);
		vi.mocked(api.request.sendAgentMessageNow).mockRejectedValueOnce(new Error("no agent"));

		render(
			<I18nProvider>
				<TaskDiffViewer
					task={task}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);

		const diffs = await screen.findAllByTestId("mock-diff");
		await user.click(within(diffs[0]).getByRole("button", { name: "Open inline comment composer" }));
		await fillText(user,screen.getByPlaceholderText("Leave a comment..."), "send me");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		await waitFor(() => {
			expect(api.request.addReviewComment).toHaveBeenCalled();
		});

		// Failed send: the comments must survive so the reviewer can retry.
		await user.click(screen.getByTestId("review-send-button"));
		await waitFor(() => {
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				text: expect.stringContaining("<comment>send me</comment>"),
			});
		});
		expect(screen.getAllByText("send me").length).toBeGreaterThan(0);
		expect(api.request.markReviewCommentsSent).not.toHaveBeenCalled();

		// Successful send: a resolved RPC only proves the keys left dev3, so the text
		// is marked as sent and kept — never destroyed on an unprovable delivery.
		vi.mocked(api.request.sendAgentMessageNow).mockResolvedValueOnce(undefined as never);
		await user.click(screen.getByTestId("review-send-button"));

		await waitFor(() => {
			expect(screen.getByTestId("review-export-sent-marker")).toBeInTheDocument();
		});
		expect(screen.getAllByText("send me").length).toBeGreaterThan(0);
		expect(api.request.markReviewCommentsSent).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", sent: [{ id: expect.any(String), body: "send me" }] }));
		expect(api.request.deleteReviewComment).not.toHaveBeenCalled();
		// Nothing is sent twice, and clearing stays an explicit, confirmed action.
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		expect(showConfirm).not.toHaveBeenCalled();
		expect(screen.getByTestId("review-reset-button")).toBeInTheDocument();
	});
});

describe("TaskDiffViewer — GitHub PR review layer", () => {
	const prTask: Task = { ...task, prNumber: 42, prUrl: "https://github.com/acme/widget/pull/42" };

	function makeThread(overrides: Record<string, unknown> = {}) {
		return {
			id: "th1",
			path: "src/app.ts",
			line: 1,
			originalLine: 1,
			startLine: null,
			diffSide: "RIGHT" as const,
			isResolved: false,
			isOutdated: false,
			comments: [
				{
					id: "c1",
					author: "alice",
					isBot: false,
					body: "Rename **this** variable.",
					createdAt: "2026-07-18T10:00:00Z",
					url: "https://github.com/acme/widget/pull/42#discussion_r1",
				},
			],
			...overrides,
		};
	}

	function makePrPayload(overrides: Record<string, unknown> = {}) {
		return {
			prNumber: 42,
			prUrl: "https://github.com/acme/widget/pull/42",
			fetchedAt: "2026-07-19T08:00:00Z",
			threads: [makeThread()],
			conversation: [
				{
					id: "ic1",
					author: "codex-bot[bot]",
					isBot: true,
					body: "LGTM but check the tests.",
					createdAt: "2026-07-18T11:00:00Z",
					url: "https://github.com/acme/widget/pull/42#issuecomment-1",
				},
			],
			...overrides,
		};
	}

	beforeEach(() => {
		_resetReviewDrafts();
		vi.clearAllMocks();
		vi.mocked(api.request.getTaskDiff).mockImplementation(async ({ mode }) => ({
			...diffPayload,
			mode,
			compareRef: mode === "uncommitted" ? null : "origin/main",
			compareLabel: mode === "uncommitted" ? "Working tree" : "origin/main",
		}));
		vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		} as never);
		vi.mocked(api.request.getTaskPrComments).mockResolvedValue(makePrPayload() as never);
		vi.mocked(api.request.sendAgentMessageNow).mockResolvedValue(undefined as never);
		localStorage.clear();
		// Inline thread anchoring is branch-mode only; open the viewer there.
		localStorage.setItem("dev3-inline-diff-mode-v1", "branch");
		document.documentElement.dataset.theme = "dark";
		Object.defineProperty(window.screen, "availWidth", {
			configurable: true,
			value: 2560,
		});
	});

	function renderViewer(viewerTask: Task = prTask) {
		return render(
			<I18nProvider>
				<TaskDiffViewer
					task={viewerTask}
					project={project}
					request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
					onBack={vi.fn()}
				/>
			</I18nProvider>,
		);
	}

	it("renders the conversation block, anchors the thread inline, exports it to XML and sends it as a fix prompt", async () => {
		const user = userEvent.setup();
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		renderViewer();
		const block = await screen.findByTestId("pr-conversation-block");
		expect(within(block).getByText("1 unresolved")).toBeInTheDocument();
		expect(api.request.getTaskPrComments).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", force: false });

		const thread = await screen.findByTestId("github-thread");
		expect(within(thread).getByText("alice")).toBeInTheDocument();
		const markdown = within(thread).getByTestId("pr-comment-markdown");
		expect(markdown.querySelector("strong")?.textContent).toBe("this");

		// Export: a selected thread lands in the XML with an origin marker.
		expect(screen.queryByTestId("review-export-github-marker")).not.toBeInTheDocument();
		await user.click(within(thread).getByTestId("github-thread-export-toggle"));
		expect(screen.getByTestId("review-export-github-marker")).toHaveTextContent("alice");
		await user.click(screen.getByRole("button", { name: "Copy" }));
		const xml = writeText.mock.calls[writeText.mock.calls.length - 1][0] as string;
		expect(xml).toContain('<review origin="github" author="alice">');
		expect(xml).toContain('<file src="src/app.ts" line=1>');
		expect(xml).toContain("[alice] Rename **this** variable.");
		expect(xml).toContain("come from GitHub PR reviewers");

		// Send: the thread goes to the agent as a fix prompt with file, snippet, and bodies.
		await user.click(within(thread).getByTestId("github-thread-send"));
		await waitFor(() => {
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
		});
		const { text, taskId } = vi.mocked(api.request.sendAgentMessageNow).mock.calls[0][0];
		expect(taskId).toBe("t1");
		expect(text).toContain("File: src/app.ts, line 1");
		expect(text).toContain('+const a = "two";');
		expect(text).toContain("[alice] wrote:");
		expect(text).toContain("Rename **this** variable.");
		expect(within(thread).getByText("Sent")).toBeInTheDocument();
	});

	describe("markdown preview", () => {
		function markdownFilePayload(file: Partial<TaskDiffResponse["files"][number]>): TaskDiffResponse {
			return {
				mode: "branch",
				compareRef: "origin/main",
				compareLabel: "origin/main",
				fallbackReason: null,
				recentCount: null,
				summary: { files: 1, insertions: 3, deletions: 1 },
				files: [
					{
						id: "docs/guide.md",
						status: "modified",
						displayPath: "docs/guide.md",
						oldPath: "docs/guide.md",
						newPath: "docs/guide.md",
						oldContent: "# Old\n",
						newContent: "# Title\n\n**bold** text\n",
						hunks: ["diff --git a/docs/guide.md b/docs/guide.md\n@@ -1 +1,3 @@\n-# Old\n+# Title\n+\n+**bold** text\n"],
						insertions: 3,
						deletions: 1,
						...file,
					},
				],
				skippedFiles: [],
			};
		}

		function renderViewer() {
			return render(
				<I18nProvider>
					<TaskDiffViewer
						task={task}
						project={project}
						request={{ mode: "branch", compareRef: "origin/main", compareLabel: "origin/main" }}
						onBack={vi.fn()}
					/>
				</I18nProvider>,
			);
		}

		it("sanitizes markup embedded in the previewed markdown", async () => {
			vi.mocked(api.request.getTaskDiff).mockResolvedValue(markdownFilePayload({
				newContent: "safe <script>alert(1)</script> <img src=\"x\" onerror=\"alert(2)\">\n",
			}));
			renderViewer();

			const preview = await screen.findByTestId("diff-md-preview");
			expect(preview.querySelector("script")).toBeNull();
			expect(preview.querySelector("[onerror]")).toBeNull();
			expect(preview.textContent).toContain("safe");
		});
	});
});
