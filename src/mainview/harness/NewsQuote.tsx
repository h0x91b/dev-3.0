import type { HarnessNewsQuote } from "../../shared/harness-news-quote";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { TaskRefText } from "../components/TaskRefText";
import { useT } from "../i18n";
import { NEWS_KINDS } from "./news-kinds";
import { HarnessIcon } from "./HarnessIcon";

/** The quotes in the message box: its field is described by them. */
export const NEWS_QUOTES_ID = "harness-news-quotes";

/** The news a message asks about: in the message box, and on the message once it is sent. `clamp`: two lines at most. */
export function NewsQuote({ quote, projectId, taskId, clamp = false }: { quote: HarnessNewsQuote; projectId: string; taskId: string; clamp?: boolean }) {
	const t = useT();
	const { icon, label } = NEWS_KINDS[quote.kind];
	const refs = [quote.pr ? `<pr:${quote.pr}>` : "", quote.task ? `<seq:${quote.task}>` : ""].filter(Boolean).join(" ");
	const refText = (text: string) => <TaskRefText text={text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />;
	return (
		<blockquote className="min-w-0 border-s-2 border-accent/60 ps-2.5 text-start" data-testid="news-quote" data-quote-skip="">
			<p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-2">
				<span className="flex items-center gap-1.5 font-medium">
					<HarnessIcon name={icon} className={`size-3.5 shrink-0 ${quote.kind === "bad" ? "text-danger" : ""}`} />
					{t(label)}
				</span>
				{refs && refText(refs)}
			</p>
			<p title={clamp ? quote.text : undefined} className={`text-sm text-fg-2 text-pretty break-words ${clamp ? "line-clamp-2" : ""}`}>{refText(quote.text)}</p>
		</blockquote>
	);
}
