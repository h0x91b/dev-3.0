/**
 * A ```mermaid fence of a harness reply, readied for drawing. dev3 owns the configuration: init directives and
 * front-matter `config` are removed (they can set theme CSS and fonts that load from the web), and so are
 * `click`/`link`/`callback` statements (navigation, callbacks and HTML tooltips). The title stays.
 */

/** Past this the fence shows as source: Mermaid's own default ceiling. */
export const MAX_MERMAID_SOURCE_CHARS = 50_000;


export interface PreparedMermaid {
	source: string;
	/** The diagram keyword (`flowchart`, `sequenceDiagram`…), or null when the first line names none Mermaid knows. */
	kind: string | null;
	/** How many lines dev3 removed: directives, front-matter config, click statements. */
	removed: number;
}

const DIRECTIVE = /%%\{[\s\S]*?\}%%/g;
// `click` in flowcharts and class diagrams; `link`/`callback` are the class diagram's own forms (`link Node "url"`).
const INTERACTION = /^\s*(click\s|(link|callback)\s+\S+\s+")/;

function stripFrontMatter(source: string): { text: string; removed: number } {
	const match = /^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/.exec(source);
	if (!match) return { text: source, removed: 0 };
	const title = match[1].split(/\r?\n/).find((line) => /^title\s*:/.test(line));
	const kept = title ? `---\n${title}\n---\n` : "";
	return { text: kept + source.slice(match[0].length), removed: match[1].split(/\r?\n/).filter((line) => line.trim()).length - (title ? 1 : 0) };
}

/** The keyword that opens the diagram (`flowchart`, `sequenceDiagram`, `xychart`…), for its header; Mermaid judges validity. */
export function diagramKind(source: string): string | null {
	for (const raw of source.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("%%") || line === "---") continue;
		const word = line.split(/[\s:;{]/)[0];
		return /^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(word) ? word.replace(/-(v2|beta)$/, "") : null;
	}
	return null;
}

export function prepareMermaidSource(code: string): PreparedMermaid {
	const front = stripFrontMatter(code);
	let removed = front.removed;
	const withoutDirectives = front.text.replace(DIRECTIVE, () => {
		removed++;
		return "";
	});
	const lines = withoutDirectives.split(/\r?\n/).filter((line) => {
		if (!INTERACTION.test(line)) return true;
		removed++;
		return false;
	});
	const source = lines.join("\n").trim();
	const body = source.replace(/^---\n[\s\S]*?\n---\n/, "");
	return { source, kind: diagramKind(body), removed };
}
