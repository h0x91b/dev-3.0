/**
 * The simple commands a bash text runs, as word lists: enough to tell `gh pr merge 5` from a file that mentions it.
 * Not a shell: what only an expansion can tell stays as written, and text it cannot read ends the last word.
 */

/** Words that stand before a command without being one. */
const KEYWORDS: ReadonlySet<string> = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "time"]);
/** Commands that run the command after them; the options that take a value of their own. */
const WRAPPERS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries({
	env: ["-u", "-C", "-S"], command: [], builtin: [], exec: ["-a"], nohup: [], sudo: ["-u", "-g"], nice: ["-n"], timeout: ["-s", "-k"], gtimeout: ["-s", "-k"],
	xargs: ["-I", "-n", "-P", "-L", "-d", "-a", "-s"], rtk: [], proxy: [], caffeinate: ["-t", "-w"], stdbuf: ["-o", "-i", "-e"],
}));
const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const DURATION = /^\d+(\.\d+)?[smhd]?$/;
/** Texts inside texts: deeper than this nothing sensible is left. */
const MAX_DEPTH = 5;

const baseName = (word: string): string => word.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd)$/i, "");

/** The index after the `)` that closes the `$(` whose text starts at `from`. */
function closing(text: string, from: number): number {
	let depth = 1;
	let quote = "";
	for (let i = from; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\" && quote !== "'") i++;
		else if (quote) quote = ch === quote ? "" : quote;
		else if (ch === "'" || ch === '"') quote = ch;
		else if (ch === "(") depth++;
		else if (ch === ")" && --depth === 0) return i + 1;
	}
	return text.length + 1;
}

/** Every simple command of `text`, the ones in `$(…)`, `sh -c "…"` and a here-document given to a shell included. */
export function shellCommands(text: string, depth = 0): string[][] {
	if (depth > MAX_DEPTH) return [];
	const found: string[][] = [];
	const inner: string[] = [];
	let words: string[] = [];
	let word = "";
	let open = false;
	let heredocs: { end: string; tabs: boolean; words: string[] }[] = [];
	const endWord = () => {
		if (open) words.push(word);
		word = "";
		open = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) found.push(words);
		words = [];
	};
	const substitution = (i: number): number => {
		const end = text[i] === "`" ? (text.indexOf("`", i + 1) + 1 || text.length + 1) : closing(text, i + 2);
		const from = text[i] === "`" ? i + 1 : i + 2;
		inner.push(text.slice(from, end - 1));
		word += text.slice(i, end);
		open = true;
		return end - 1;
	};
	const substitutes = (i: number) => text[i] === "`" || (text[i] === "$" && text[i + 1] === "(");
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\") {
			if (text[i + 1] === "\n") i++;
			else {
				word += text[++i] ?? "";
				open = true;
			}
		} else if (ch === "'") {
			const end = text.indexOf("'", i + 1);
			word += text.slice(i + 1, end < 0 ? text.length : end);
			open = true;
			i = end < 0 ? text.length : end;
		} else if (ch === '"') {
			open = true;
			for (i++; i < text.length && text[i] !== '"'; i++) {
				if (text[i] === "\\" && i + 1 < text.length) word += text[++i];
				else if (substitutes(i)) i = substitution(i);
				else word += text[i];
			}
		} else if (substitutes(i)) i = substitution(i);
		else if (ch === "#" && !open) {
			const end = text.indexOf("\n", i);
			i = (end < 0 ? text.length : end) - 1;
		} else if (text.startsWith("<<<", i)) {
			endWord();
			i += 2;
		} else if (text.startsWith("<<", i)) {
			endWord();
			const head = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(text.slice(i, i + 200));
			if (head) {
				heredocs.push({ end: head[2] ?? head[3] ?? head[4], tabs: head[1] === "-", words });
				i += head[0].length - 1;
			} else i++;
		} else if (ch === "\n") {
			endCommand();
			for (const doc of heredocs) {
				const lines: string[] = [];
				while (i < text.length) {
					const end = text.indexOf("\n", i + 1);
					const line = text.slice(i + 1, end < 0 ? text.length : end);
					i = end < 0 ? text.length : end;
					if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.end) break;
					lines.push(line);
				}
				if (SHELLS.has(baseName(unwrapped(doc.words)[0] ?? ""))) inner.push(lines.join("\n"));
			}
			heredocs = [];
		} else if (ch === ">" || ch === "<" || ch === " " || ch === "\t" || ch === "\r") endWord();
		else if (ch === "&" && (text[i - 1] === ">" || text[i - 1] === "<")) endWord();
		else if (ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")") endCommand();
		else {
			word += ch;
			open = true;
		}
	}
	endCommand();
	const commands: string[][] = [];
	for (const raw of found) {
		const command = unwrapped(raw);
		if (!command.length) continue;
		commands.push(command);
		const script = command[0] === "eval" ? command.slice(1).join(" ") : SHELLS.has(command[0]) ? command[command.findIndex((each) => /^-[a-z]*c$/.test(each)) + 1 || command.length] : undefined;
		if (script) inner.push(script);
	}
	return [...commands, ...inner.flatMap((each) => shellCommands(each, depth + 1))];
}

/** A command without the keywords, assignments and wrappers before it, its program as a bare name. */
function unwrapped(words: readonly string[]): string[] {
	let at = 0;
	while (at < words.length) {
		const name = baseName(words[at]);
		if (KEYWORDS.has(words[at]) || ASSIGNMENT.test(words[at])) at++;
		else if (WRAPPERS.has(name)) {
			for (at++; at < words.length && (words[at].startsWith("-") || DURATION.test(words[at])); at++) if (WRAPPERS.get(name)?.includes(words[at])) at++;
		} else return [name, ...words.slice(at + 1)];
	}
	return [];
}
