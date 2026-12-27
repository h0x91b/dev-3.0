import { type HTMLAttributes, type ReactNode, useMemo } from "react";
import { splitUserText, type UserTextPiece } from "../../shared/user-quotes";
import { TaskRefText } from "../components/TaskRefText";
import { useT } from "../i18n";
import { CopyButton } from "./HarnessBlocks";
import { USER_QUOTE_ATTR } from "./reply-selection";

function UserQuote({ piece }: { piece: UserTextPiece }) {
	const t = useT();
	return (
		<div role="blockquote" className="my-2 flex items-start gap-1 rounded-md border-s-[3px] border-edge-active bg-fg/[0.06] ps-3 pe-1 first:mt-0 last:mb-0" data-testid="harness-user-quote">
			<pre {...{ [USER_QUOTE_ATTR]: piece.mark }} className="m-0 min-w-0 flex-1 self-center whitespace-pre-wrap py-1.5 [font:inherit] [overflow-wrap:anywhere] [tab-size:4] [text-wrap:wrap]" dir="auto">
				{piece.text}
			</pre>
			<CopyButton text={piece.text} label={t("harness.copyQuote")} testId="harness-user-quote-copy" />
		</div>
	);
}

/** Blank lines beside a quote block only separated it from the text; its margin does that now. */
function besideQuotes(text: string, first: boolean, last: boolean): string {
	const lines = text.split("\n");
	let start = 0;
	let end = lines.length;
	if (!first) while (start < end && !lines[start].trim()) start++;
	if (!last) while (end > start && !lines[end - 1].trim()) end--;
	return lines.slice(start, end).join("\n");
}

interface UserTextProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
	text: string;
	contextProjectId?: string;
	taskId?: string;
	/** Goes on after the words, on their line; told when a quote block ends them. */
	trailing?: (afterQuote: boolean) => ReactNode;
}

/** Words the user wrote, as typed, with their `"""` and `!!!` blocks drawn as quotes. The box's class keeps whitespace. */
export function UserText({ text, contextProjectId, taskId, trailing, ...box }: UserTextProps) {
	const pieces = useMemo(() => splitUserText(text), [text]);
	const words = (value: string) => <TaskRefText text={value} contextProjectId={contextProjectId} taskId={taskId} pathLinks={false} />;
	if (!pieces.some((piece) => piece.kind === "quote")) {
		return (
			<p {...box}>
				{words(text)}
				{trailing?.(false)}
			</p>
		);
	}
	return (
		<div {...box} data-has-quotes="">
			{pieces.map((piece, index) => (piece.kind === "quote" ? <UserQuote key={index} piece={piece} /> : <span key={index}>{words(besideQuotes(piece.text, index === 0, index === pieces.length - 1))}</span>))}
			{trailing?.(pieces[pieces.length - 1].kind === "quote")}
		</div>
	);
}
