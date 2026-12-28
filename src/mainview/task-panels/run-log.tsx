import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Dev3RunLogCursor } from "../../shared/dev3-task-runs";
import type { Task } from "../../shared/types";
import { useT } from "../i18n";
import { api } from "../rpc";
import type { RunRef } from "./task-runs";

const POLL_MS = 500;
/** What stays on screen while the log follows its end; a reader who scrolled up keeps four times as much. */
const KEEP_CHARS = 160_000;
const KEEP_CHUNKS = 600;

const URL_RE = /https?:\/\/(?:\[[0-9a-f:.]+\])?[^\s<>"'`()[\]{}]*/gi;

interface Chunk {
	id: number;
	text: string;
	/** Output is missing before this one. */
	skipped: boolean;
}

/** Plain text with its http(s) addresses as links; punctuation that ends a sentence is not part of one. */
function linked(text: string): ReactNode[] {
	const parts: ReactNode[] = [];
	let at = 0;
	for (const match of text.matchAll(URL_RE)) {
		const url = match[0].replace(/[.,;:!?]+$/, "");
		if (!URL.canParse(url)) continue;
		parts.push(text.slice(at, match.index), <a key={match.index} href={url} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-emphasis">{url}</a>);
		at = match.index + url.length;
	}
	parts.push(text.slice(at));
	return parts;
}

/** Never re-rendered once it is on screen, so new output costs only itself and a text selection survives it. */
const LogChunk = memo(function LogChunk({ chunk }: { chunk: Chunk }) {
	const t = useT();
	return <span>{chunk.skipped && <span className="text-fg-muted">{`${t("taskOutput.skipped")}\n`}</span>}{linked(chunk.text)}</span>;
});

function trimmed(chunks: Chunk[], keep: number): Chunk[] {
	let chars = 0;
	let from = chunks.length;
	while (from > 0 && chunks.length - from < (keep / KEEP_CHARS) * KEEP_CHUNKS && chars < keep) chars += chunks[--from].text.length;
	return from === 0 ? chunks : chunks.slice(from);
}

/** One run's output, following its end. Reads only what is new, and only while it is on screen. */
export function RunLog({ task, run, shown }: { task: Task; run: RunRef; shown: boolean }) {
	const t = useT();
	const [chunks, setChunks] = useState<Chunk[] | null>(null);
	const cursor = useRef<Dev3RunLogCursor | null>(null);
	const flood = useRef(false);
	const nextId = useRef(0);
	const stick = useRef(true);
	const ref = useRef<HTMLPreElement>(null);
	const { id: taskId, projectId } = task;
	const { kind, name } = run;

	useEffect(() => {
		if (!shown) return;
		let gone = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const read = async () => {
			if (!document.hidden) {
				try {
					const log = await api.request.readDev3RunLog({ taskId, projectId, kind, name, after: cursor.current, flood: flood.current });
					if (gone) return;
					// The first read starts at the log's end by design; only a later jump means output outruns the reads.
					flood.current = log.skipped && !!cursor.current && !log.reset;
					cursor.current = log.cursor;
					const added = log.text ? [{ id: nextId.current++, text: log.text, skipped: log.skipped }] : [];
					setChunks((now) => {
						if (now && !log.reset && added.length === 0) return now;
						// Lines before a gap lead nowhere: whoever follows the end gets the new ones only.
						const drop = log.reset || (log.skipped && stick.current);
						return trimmed([...(drop ? [] : (now ?? [])), ...added], stick.current ? KEEP_CHARS : KEEP_CHARS * 4);
					});
				} catch { /* the next read tries again from the same place */ }
			}
			// The next read waits for this one, so a slow answer never queues up.
			if (!gone) timer = setTimeout(read, POLL_MS);
		};
		void read();
		return () => {
			gone = true;
			clearTimeout(timer);
		};
	}, [shown, taskId, projectId, kind, name]);

	useLayoutEffect(() => {
		const el = ref.current;
		if (el && shown && stick.current) el.scrollTop = el.scrollHeight;
	}, [chunks, shown]);

	return (
		<pre
			ref={ref}
			tabIndex={0}
			onScroll={(event) => {
				const el = event.currentTarget;
				// A hidden tab reports a scroll to 0 that nobody made.
				if (el.clientHeight > 0) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
			}}
			data-testid="task-output-log"
			className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-base/60 px-3 py-2 font-mono text-xs leading-[1.45] text-fg-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
		>
			{chunks?.length === 0 ? t("taskOutput.noOutput") : chunks?.map((chunk) => <LogChunk key={chunk.id} chunk={chunk} />)}
		</pre>
	);
}
