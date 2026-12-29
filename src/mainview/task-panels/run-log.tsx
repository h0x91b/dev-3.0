import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Dev3RunLogCursor } from "../../shared/dev3-task-runs";
import type { Task } from "../../shared/types";
import { useT } from "../i18n";
import { api } from "../rpc";
import { parseAnsi, plainStyle, type AnsiRun } from "../utils/ansi-to-html";
import { logStyle, useLogTheme } from "./log-ink";
import type { RunRef } from "./task-runs";

const POLL_MS = 500;
/** What stays on screen while the log follows its end; a reader who scrolled up keeps four times as much. */
const KEEP_CHARS = 160_000;
const KEEP_CHUNKS = 600;

const URL_RE = /https?:\/\/(?:\[[0-9a-f:.]+\])?[^\s<>"'`()[\]{}]*/gi;

interface Chunk {
	id: number;
	runs: AnsiRun[];
	length: number;
	/** Output is missing before this one. */
	skipped: boolean;
}

/** Where the http(s) addresses are; punctuation that ends a sentence is not part of one. */
function addresses(text: string): Array<{ from: number; to: number; url: string }> {
	return [...text.matchAll(URL_RE)].flatMap((match) => {
		const url = match[0].replace(/[.,;:!?]+$/, "");
		return URL.canParse(url) ? [{ from: match.index, to: match.index + url.length, url }] : [];
	});
}

/** The runs with their colours, and links over them: a server often prints the port of its address in bold. */
function drawn(runs: readonly AnsiRun[], theme: string): ReactNode[] {
	let run = 0;
	let start = 0;
	/** Everything up to `to`, going on from the last call. */
	let at = 0;
	const upTo = (to: number): ReactNode[] => {
		const parts: ReactNode[] = [];
		while (at < to) {
			const { text, style } = runs[run];
			const end = Math.min(to, start + text.length);
			const part = text.slice(at - start, end - start);
			const look = logStyle(style, theme);
			parts.push(look ? <span key={at} className={look.className || undefined} style={look.css}>{part}</span> : part);
			at = end;
			if (at === start + text.length) start += runs[run++].text.length;
		}
		return parts;
	};
	const text = runs.map((each) => each.text).join("");
	const parts: ReactNode[] = [];
	for (const { from, to, url } of addresses(text)) {
		parts.push(...upTo(from));
		parts.push(<a key={from} href={url} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-emphasis">{upTo(to)}</a>);
	}
	parts.push(...upTo(text.length));
	return parts;
}

/** Drawn once per theme, so new output costs only itself and a text selection survives it. */
const LogChunk = memo(function LogChunk({ chunk, theme }: { chunk: Chunk; theme: string }) {
	const t = useT();
	return <span>{chunk.skipped && <span className="text-fg-muted">{`${t("taskOutput.skipped")}\n`}</span>}{drawn(chunk.runs, theme)}</span>;
});

function trimmed(chunks: Chunk[], keep: number): Chunk[] {
	let chars = 0;
	let from = chunks.length;
	while (from > 0 && chunks.length - from < (keep / KEEP_CHARS) * KEEP_CHUNKS && chars < keep) chars += chunks[--from].length;
	return from === 0 ? chunks : chunks.slice(from);
}

/** One run's output, following its end. Reads only what is new, and only while it is on screen. */
export function RunLog({ task, run, shown }: { task: Task; run: RunRef; shown: boolean }) {
	const t = useT();
	const [chunks, setChunks] = useState<Chunk[] | null>(null);
	const cursor = useRef<Dev3RunLogCursor | null>(null);
	const flood = useRef(false);
	const nextId = useRef(0);
	/** The colours in force where the last read ended. */
	const style = useRef(plainStyle());
	const theme = useLogTheme();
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
					const parsed = parseAnsi(log.text, log.reset || log.skipped ? undefined : style.current);
					style.current = parsed.style;
					const added = log.text ? [{ id: nextId.current++, runs: parsed.runs, length: log.text.length, skipped: log.skipped }] : [];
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
			{chunks?.length === 0 ? t("taskOutput.noOutput") : chunks?.map((chunk) => <LogChunk key={chunk.id} chunk={chunk} theme={theme} />)}
		</pre>
	);
}
