import type { ILink, ILinkProvider } from "ghostty-web";
import { findDeepLinksInText } from "../shared/deep-link";
import { findRefsInText } from "../shared/task-refs";
import { findGitHubRefsInText } from "../shared/github-refs";
import { findPathRefsInText } from "../shared/path-refs";
import { covers, createRowScan, getLogicalLines, mapRangeToBuffer, type BufferRange, type RowScan, type ScanTerminal } from "./terminal-file-links";

/**
 * Turns a bare `dev3://…` link, a `<seq:N>` / `<pr:N>` / `<path:…>` reference and an
 * `owner/repo#N` mention in terminal output into a Cmd/Ctrl+Click link. The
 * caller tells them apart (`parseRefUri`, `parsePathRefUri`, `parseGitHubRef`).
 *
 * ghostty-web's built-in URL provider only knows http(s), mailto, ftp, ssh,
 * git, tel, magnet, gemini, gopher and news — a custom scheme is invisible to
 * it, so a printed deep link was plain text on every backend. Detection reuses
 * the file-path provider's logical-line reassembly, because a task link is ~47
 * characters and wraps in a narrow pane; resolution happens on activation, so
 * nothing here touches the boards.
 */

export interface DeepLinkProviderOptions {
	term: ScanTerminal;
	/** The cell a click landed on — see the re-resolve in `activate`. */
	cellFromEvent?: (event: MouseEvent) => { y: number; x: number } | undefined;
	onActivate: (uri: string, event: MouseEvent) => void;
}

export interface DeepLinkProvider extends ILinkProvider {
	/** Link ranges for a set of absolute buffer rows — the underline overlay's feed. */
	linksForRows(ys: number[], scan?: RowScan): BufferRange[];
	/** The deep link under cell (y, x) — the touch link sheet's feed. */
	linkAt(y: number, x: number): string | undefined;
}

interface RowLink {
	uri: string;
	segments: BufferRange[];
}

export function createDeepLinkProvider(options: DeepLinkProviderOptions): DeepLinkProvider {
	function linkAt(y: number, x: number): string | undefined {
		try {
			return computeLinks(y).find(({ segments }) => segments.some((range) => covers(range, y, x)))?.uri;
		} catch {
			return undefined;
		}
	}

	function computeLinks(y: number, scan = createRowScan(options.term)): RowLink[] {
		const links: RowLink[] = [];
		for (const logical of getLogicalLines(scan.getLine, y, scan.cache)) {
			for (const match of findDeepLinksInText(logical.text)) {
				const segments = mapRangeToBuffer(logical.rows, match.start, match.end);
				if (segments.length > 0) links.push({ uri: match.raw, segments });
			}
			for (const match of [...findRefsInText(logical.text), ...findPathRefsInText(logical.text)]) {
				const segments = mapRangeToBuffer(logical.rows, match.start, match.end - 1);
				if (segments.length > 0) links.push({ uri: match.raw, segments });
			}
			for (const match of findGitHubRefsInText(logical.text)) {
				const segments = mapRangeToBuffer(logical.rows, match.start, match.end - 1);
				if (segments.length > 0) links.push({ uri: match.raw, segments });
			}
		}
		return links;
	}

	return {
		provideLinks(y, callback) {
			try {
				// One ILink per row segment: ghostty hit-tests a multi-row range as
				// whole rows, which would claim a split window's other pane.
				const links: ILink[] = computeLinks(y).flatMap(({ uri, segments }) =>
					segments.map((range) => ({
						text: uri,
						range,
						activate: (event: MouseEvent) => {
							if (!(event.ctrlKey || event.metaKey)) return;
							// Claude Code prints `<seq:N>` as an OSC 8 link, and ghostty-web caches
							// links by hyperlink id, shared by every such link on screen — so this
							// closure may be another ref's. The cell under the cursor decides.
							const cell = options.cellFromEvent?.(event);
							options.onActivate((cell && linkAt(cell.y, cell.x)) ?? uri, event);
						},
					})),
				);
				callback(links.length > 0 ? links : undefined);
			} catch {
				callback(undefined);
			}
		},
		linksForRows(ys, scan = createRowScan(options.term)) {
			const ranges: BufferRange[] = [];
			const seen = new Set<string>();
			for (const y of ys) {
				try {
					for (const { segments } of computeLinks(y, scan)) {
						for (const range of segments) {
							const key = `${range.start.y}:${range.start.x}:${range.end.x}`;
							if (seen.has(key)) continue;
							seen.add(key);
							ranges.push(range);
						}
					}
				} catch {
					// skip unreadable rows
				}
			}
			return ranges;
		},
		linkAt,
		dispose() {},
	};
}
