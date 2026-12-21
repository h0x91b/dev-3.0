import { rangeQuoteText, readReplySelection } from "../reply-selection";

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
<div data-reply-quote="" data-reply-streaming="false">
	<ol>
		<li><strong>Data on real sales from marketplaces.</strong> Shows what really sells.</li>
		<li>Second <em>item</em> with <code>code</code></li>
	</ol>
	<p>After the list.</p>
</div>`;

describe("readReplySelection", () => {
	it("quotes only the selected bold phrase, without the list around it", () => {
		const root = mount(REPLY);
		const selected = readReplySelection(select(root, "Data on real sales", "marketplaces."), root);
		expect(selected?.excerpt).toBe("Data on real sales from marketplaces.");
	});

	it("keeps a partial word selection exact", () => {
		const root = mount(REPLY);
		const node = textNode(root, "Shows what");
		const selection = select(root, "Shows what", "Shows what", { start: node.nodeValue!.indexOf("what"), end: node.nodeValue!.indexOf("really") + 6 });
		expect(readReplySelection(selection, root)?.excerpt).toBe("what really");
	});

	it("breaks lines where list items and paragraphs break, and drops Markdown emphasis", () => {
		const root = mount(REPLY);
		const selected = readReplySelection(select(root, "Data on real sales", "After the list."), root);
		expect(selected?.excerpt).toBe("Data on real sales from marketplaces. Shows what really sells.\nSecond item with code\n\nAfter the list.");
	});

	it("keeps code block lines as written", () => {
		const root = mount(`<div data-reply-quote=""><pre><code>const a = 1;\n  return a;</code></pre></div>`);
		expect(readReplySelection(select(root, "const a", "return a;"), root)?.excerpt).toBe("const a = 1;\n  return a;");
	});

	it("leaves controls, hidden and assistive-only text out of the quote", () => {
		const root = mount(`<div data-reply-quote="">
			<p>Visible start</p>
			<button>Copy code</button>
			<span class="sr-only">screen reader only</span>
			<span aria-hidden="true">decoration</span>
			<details><summary>Shown summary</summary><p>folded body</p></details>
			<p hidden>hidden paragraph</p>
			<div data-quote-skip=""><span>typescript</span></div>
			<p>Visible end</p>
		</div>`);
		const excerpt = readReplySelection(select(root, "Visible start", "Visible end"), root)?.excerpt ?? "";
		expect(excerpt).toContain("Visible start");
		expect(excerpt).toContain("Shown summary");
		expect(excerpt).toContain("Visible end");
		for (const leaked of ["Copy code", "screen reader only", "decoration", "folded body", "hidden paragraph", "typescript"]) expect(excerpt).not.toContain(leaked);
	});

	it("breaks highlighted code lines and drops a header hidden by CSS", () => {
		const root = mount(`<div data-reply-quote=""><p>Before code</p><div><div style="display: none"><span>ts</span></div><pre><code><span style="display: block">const a = 1;</span><span style="display: block">  return a;</span></code></pre></div><p>After code</p></div>`);
		expect(readReplySelection(select(root, "Before code", "After code"), root)?.excerpt).toBe("Before code\n\nconst a = 1;\n  return a;\n\nAfter code");
	});

	it("keeps markup inside the reply as literal text", () => {
		const root = mount(`<div data-reply-quote=""><p>Use &lt;script&gt;alert(1)&lt;/script&gt; never</p></div>`);
		expect(readReplySelection(select(root, "Use", "never"), root)?.excerpt).toBe("Use <script>alert(1)</script> never");
	});

	it("offers nothing for a selection that leaves its reply", () => {
		const root = mount(`<div data-reply-quote=""><p>first reply</p></div><div data-testid="tool">tool output</div><div data-reply-quote=""><p>second reply</p></div>`);
		expect(readReplySelection(select(root, "first reply", "second reply"), root)).toBeNull();
		expect(readReplySelection(select(root, "first reply", "tool output"), root)).toBeNull();
	});

	it("offers nothing outside replies, in a streaming reply, outside the root, or for a collapsed selection", () => {
		const root = mount(`<div data-testid="user"><p>my own message</p></div><div data-reply-quote="" data-reply-streaming="true"><p>still streaming</p></div>`);
		expect(readReplySelection(select(root, "my own", "message"), root)).toBeNull();
		expect(readReplySelection(select(root, "still", "streaming"), root)).toBeNull();
		const other = document.createElement("div");
		expect(readReplySelection(select(root, "still", "streaming"), other)).toBeNull();
		const selection = window.getSelection()!;
		selection.collapseToStart();
		expect(readReplySelection(selection, root)).toBeNull();
		expect(readReplySelection(null, root)).toBeNull();
	});

	it("offers nothing for a whitespace-only selection", () => {
		const root = mount(`<div data-reply-quote=""><p>a</p>   <p>b</p></div>`);
		const gap = Array.from(root.firstElementChild!.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && !node.nodeValue!.trim())!;
		const range = document.createRange();
		range.setStart(gap, 0);
		range.setEnd(gap, gap.nodeValue!.length);
		expect(rangeQuoteText(range)).toBe("");
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		expect(readReplySelection(selection, root)).toBeNull();
	});
});
