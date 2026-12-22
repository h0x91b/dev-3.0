import type { Context } from "cordis";
import type { BoardService, BoardTaskCardProps } from "../../mainview/board-views/board-service";
import type { BoardViewDef } from "../../mainview/board-views/registry";
import type { CommandRunContext, ExtensionCommandDef } from "../../mainview/commands/public";
import type { HarnessCodeBlock, HarnessMarkdownBlockDef, HarnessPanelDef, HarnessPanelProps, HarnessToolCall, HarnessToolRendererDef } from "../../mainview/harness-slots/public";
import type { Locale as RealLocale } from "../../mainview/i18n";
import type * as pub from "./contract";

/**
 * Checked by `bun run lint`, never run: `contract.ts` is written by hand, and each line below stops compiling
 * when dev3's real types and it part ways. What dev3 hands over must fit the published type; what an extension
 * hands back must fit dev3's own.
 */
type Fits<From extends To, To> = [From, To];
type Same<A extends B, B extends C, C = A> = [A, B, C];

export type ExtensionTypesConformance = [
	Same<RealLocale, pub.Locale>,
	// dev3 → extension. TaskCard takes the task `ctx.board` gave out, which is always a whole one.
	Fits<Omit<BoardService, "TaskCard">, Omit<pub.Board, "TaskCard">>,
	Same<keyof BoardService, keyof pub.Board>,
	Same<keyof BoardTaskCardProps, keyof pub.TaskCardProps>,
	Fits<CommandRunContext, pub.CommandRun>,
	Same<keyof CommandRunContext, keyof pub.CommandRun>,
	Fits<HarnessCodeBlock, pub.CodeBlock>,
	Same<keyof HarnessCodeBlock, keyof pub.CodeBlock>,
	Fits<HarnessToolCall, pub.ToolCall>,
	Same<keyof HarnessToolCall, keyof pub.ToolCall>,
	Fits<HarnessPanelProps, pub.ConversationPanelProps>,
	Same<keyof HarnessPanelProps, keyof pub.ConversationPanelProps>,
	// extension → dev3.
	Fits<pub.BoardView, BoardViewDef & { order?: number }>,
	Fits<pub.Command, ExtensionCommandDef>,
	Fits<pub.MarkdownBlockRenderer, HarnessMarkdownBlockDef>,
	Fits<pub.ToolRenderer, HarnessToolRendererDef>,
	Fits<pub.ConversationPanel, HarnessPanelDef>,
	// Every slot the manifest can name is on the published context, next to `board` and `on`.
	Fits<Exclude<keyof pub.ExtensionContext, "board" | "on">, keyof Context | "commands">,
];
