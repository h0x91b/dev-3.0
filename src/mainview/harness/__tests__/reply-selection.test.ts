import { chatTextBlockAt, rangeQuoteText, readChatSelection } from "../reply-selection";

function mount(html: string): HTMLElement {
	const root = document.createElement("div");
	root.innerHTML = html;
	document.body.replaceChildren(root);
	return root;
}

function textNode(root: HTMLElement, text: string): Text {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue?.includes(text)) return node as Text;
	throw new Error(`no text node with ${text}`);
}

/** Selects from the start of `from` to the end of `to` (each matched by a substring of its text node). */
function select(root: HTMLElement, from: string, to: string, offsets?: { start?: number; end?: number }): Selection {
	const start = textNode(root, from);
	const end = textNode(root, to);
	const range = document.createRange();
	range.setStart(start, offsets?.start ?? start.nodeValue!.indexOf(from));
	range.setEnd(end, offsets?.end ?? end.nodeValue!.indexOf(to) + to.length);
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	return selection;
}

const REPLY = `
<div data-chat-text="" data-reply-quote="" data-reply-streaming="false">
	<ol>
		<li><strong>Data on real sales from marketplaces.</strong> Shows what really sells.</li>
		<li>Second <em>item</em> with <code>code</code></li>
	</ol>
	<p>After the list.</p>
</div>`;

describe("readChatSelection", () => {
	it("quotes only the selected bold phrase, without the list around it", () => {
		const root = mount(REPLY);
		const selected = readChatSelection(select(root, "Data on real sales", "marketplaces."), root);
		expect(selected?.excerpt).toBe("Data on real sales from marketplaces.");
	});

	it("keeps a partial word selection exact", () => {
		const root = mount(REPLY);
		const node = textNode(root, "Shows what");
		const selection = select(root, "Shows what", "Shows what", { start: node.nodeValue!.indexOf("what"), end: node.nodeValue!.indexOf("really") + 6 });
		expect(readChatSelection(selection, root)?.excerpt).toBe("what really");
	});

	it("breaks lines where list items and paragraphs break, and drops Markdown emphasis", () => {
		const root = mount(REPLY);
		const selected = readChatSelection(select(root, "Data on real sales", "After the list."), root);
		expect(selected?.excerpt).toBe("Data on real sales from marketplaces. Shows what really sells.\nSecond item with code\n\nAfter the list.");
	});

	it("keeps code block lines as written", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><pre><code>const a = 1;\n  return a;</code></pre></div>`);
		expect(readChatSelection(select(root, "const a", "return a;"), root)?.excerpt).toBe("const a = 1;\n  return a;");
	});

	it("leaves controls, hidden and assistive-only text out of the quote", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote="">
			<p>Visible start</p>
			<button>Copy code</button>
			<span class="sr-only">screen reader only</span>
			<span aria-hidden="true">decoration</span>
			<details><summary>Shown summary</summary><p>folded body</p></details>
			<p hidden>hidden paragraph</p>
			<div data-quote-skip=""><span>typescript</span></div>
			<p>Visible end</p>
		</div>`);
		const excerpt = readChatSelection(select(root, "Visible start", "Visible end"), root)?.excerpt ?? "";
		expect(excerpt).toContain("Visible start");
		expect(excerpt).toContain("Shown summary");
		expect(excerpt).toContain("Visible end");
		for (const leaked of ["Copy code", "screen reader only", "decoration", "folded body", "hidden paragraph", "typescript"]) expect(excerpt).not.toContain(leaked);
	});

	it("breaks highlighted code lines and drops a header hidden by CSS", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><p>Before code</p><div><div style="display: none"><span>ts</span></div><pre><code><span style="display: block">const a = 1;</span><span style="display: block">  return a;</span></code></pre></div><p>After code</p></div>`);
		expect(readChatSelection(select(root, "Before code", "After code"), root)?.excerpt).toBe("Before code\n\nconst a = 1;\n  return a;\n\nAfter code");
	});

	it("puts a table row on one line with its cells tab-separated", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><table><thead><tr><th>Stage</th><th>Time</th></tr></thead><tbody><tr><td>Export</td><td>1 <strong>day</strong></td></tr></tbody></table></div>`);
		expect(readChatSelection(select(root, "Stage", "day"), root)?.excerpt).toBe("Stage\tTime\nExport\t1 day");
	});

	it("keeps markup inside the reply as literal text", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><p>Use &lt;script&gt;alert(1)&lt;/script&gt; never</p></div>`);
		expect(readChatSelection(select(root, "Use", "never"), root)?.excerpt).toBe("Use <script>alert(1)</script> never");
	});

	it("offers nothing for a selection that leaves its reply", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><p>first reply</p></div><div data-testid="tool">tool output</div><div data-chat-text="" data-reply-quote=""><p>second reply</p></div>`);
		expect(readChatSelection(select(root, "first reply", "second reply"), root)).toBeNull();
		expect(readChatSelection(select(root, "first reply", "tool output"), root)).toBeNull();
	});

	it("offers nothing outside replies, outside the root, or for a collapsed selection", () => {
		const root = mount(`<div data-testid="user"><p>my own message</p></div><div data-chat-text="" data-reply-quote="" data-reply-streaming="true"><p>still streaming</p></div>`);
		expect(readChatSelection(select(root, "still", "streaming"), root)).toMatchObject({ excerpt: "still streaming", quotable: true });
		expect(readChatSelection(select(root, "my own", "message"), root)).toBeNull();
		const other = document.createElement("div");
		expect(readChatSelection(select(root, "still", "streaming"), other)).toBeNull();
		const selection = window.getSelection()!;
		selection.collapseToStart();
		expect(readChatSelection(selection, root)).toBeNull();
		expect(readChatSelection(null, root)).toBeNull();
	});

	it("offers nothing for a whitespace-only selection", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote=""><p>a</p>   <p>b</p></div>`);
		const gap = Array.from(root.firstElementChild!.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && !node.nodeValue!.trim())!;
		const range = document.createRange();
		range.setStart(gap, 0);
		range.setEnd(gap, gap.nodeValue!.length);
		expect(rangeQuoteText(range)).toBe("");
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		expect(readChatSelection(selection, root)).toBeNull();
	});
});

describe("chat text roots and blocks", () => {
	it("copies the user's own words but never offers them for a comment", () => {
		const root = mount(`<p data-chat-text="">my **own** message</p><div data-chat-text="" data-reply-quote=""><p>a reply</p></div>`);
		expect(readChatSelection(select(root, "my", "message"), root)).toMatchObject({ excerpt: "my **own** message", quotable: false });
		expect(readChatSelection(select(root, "a reply", "a reply"), root)).toMatchObject({ excerpt: "a reply", quotable: true });
	});

	it("finds the paragraph, item, fence or table under a right-click, in a streaming reply too, and nothing on chrome", () => {
		const root = mount(`<div data-chat-text="" data-reply-quote="" data-reply-streaming="false">
			<p>First <strong>para</strong></p>
			<ul><li>item <em>one</em></li></ul>
			<div class="dev3-reply-code"><div data-quote-skip=""><button>Copy</button></div><pre><code>let x = 1;</code></pre></div>
			<table><tbody><tr><td>cell</td></tr></tbody></table>
		</div>
		<div data-chat-text="" data-reply-quote="" data-reply-streaming="true"><p>streaming</p></div>
		<div data-testid="tool"><p>tool output</p></div>`);
		const at = (text: string) => chatTextBlockAt(textNode(root, text), root);
		expect(at("para")?.block.tagName).toBe("P");
		expect(at("one")?.block.tagName).toBe("LI");
		expect(at("let x")?.block.tagName).toBe("PRE");
		expect(at("cell")?.block.tagName).toBe("TABLE");
		expect(at("para")?.quotable).toBe(true);
		expect(chatTextBlockAt(root.querySelector("button"), root)).toBeNull();
		expect(at("streaming")).toMatchObject({ quotable: true });
		expect(at("tool output")).toBeNull();
		expect(chatTextBlockAt(textNode(root, "para"), document.createElement("div"))).toBeNull();
	});
});
