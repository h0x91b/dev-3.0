/** What runs in the page: follows one visible line from frame to frame, beside the input the page received. */

export interface Frame {
	/** ms since the recording began. */
	at: number;
	/** How far the followed line went down since the frame before, in px. */
	move: number;
	/** How far the wheel asked it to go. */
	input: number;
	/** The part of `move` no input explains, filled in by `measure.ts`. */
	extra?: number;
	scrollTop: number;
	scrollHeight: number;
	/** Rows were added or removed since the frame before. */
	rows: boolean;
}

export interface Trace {
	frames: Frame[];
	turns: number;
	nodes: number;
}

export const recorder = `
window.__chatScroll = (() => {
	const scroller = () => document.querySelector('[data-testid="harness-transcript"]');
	const LINES = 'p, li, pre, tr, h3, summary, img, [data-run-story]';
	const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const lines = () => [...scroller().querySelectorAll('[data-testid="harness-stream"] ' + ':is(' + LINES + ')')];
	const seenTurns = new Set();
	let running = false;
	let trace = null;
	let input = 0;
	let line = null;
	const onWheel = (event) => { input -= event.deltaY; };
	const pick = (el) => {
		const view = el.getBoundingClientRect();
		const middle = view.top + view.height / 2;
		let best = null;
		let far = Infinity;
		const row = [...el.querySelectorAll('[data-entry-id]')].filter((row) => { const r = row.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; });
		for (const candidate of row.flatMap((row) => [...row.querySelectorAll(LINES)])) {
			const rect = candidate.getBoundingClientRect();
			if (rect.height === 0) continue;
			const away = rect.top > middle ? rect.top - middle : rect.bottom < middle ? middle - rect.bottom : 0;
			if (away < far) { far = away; best = { element: candidate, top: rect.top, text: candidate.textContent, tag: candidate.tagName }; }
		}
		return best;
	};
	const now = (held) => {
		if (!held) return null;
		if (held.element.isConnected) return held.element.getBoundingClientRect().top;
		const same = lines().filter((candidate) => candidate.tagName === held.tag && candidate.textContent === held.text && held.text);
		return same.length === 1 ? same[0].getBoundingClientRect().top : null;
	};
	const note = () => {
		for (const row of scroller().querySelectorAll('[data-entry-id]')) for (const id of row.getAttribute('data-entry-id').split(' ')) seenTurns.add(id);
	};
	const start = () => {
		const el = scroller();
		el.addEventListener('wheel', onWheel, { passive: true });
		running = true;
		input = 0;
		seenTurns.clear();
		trace = { frames: [], turns: 0, nodes: 0 };
		line = pick(el);
		const began = performance.now();
		let edges = '';
		const tick = () => {
			if (!running) { observer.disconnect(); probe.remove(); return; }
			const top = now(line);
			const rows = el.querySelectorAll('[data-entry-id]');
			const ends = (rows[0]?.getAttribute('data-entry-id') ?? '') + (rows[rows.length - 1]?.getAttribute('data-entry-id') ?? '');
			trace.frames.push({ at: performance.now() - began, move: top === null || !line ? 0 : top - line.top, lost: top === null, input, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, rows: ends !== edges });
			if (ends !== edges) { note(); trace.nodes = Math.max(trace.nodes, el.querySelectorAll('*').length); }
			edges = ends;
			input = 0;
			line = pick(el);
			next();
		};
		// Each frame as it is painted: a size observer made last hears of its box after the chat's own put the frame right.
		const probe = document.createElement('i');
		probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden';
		document.body.append(probe);
		const observer = new ResizeObserver(tick);
		observer.observe(probe);
		const next = () => requestAnimationFrame(() => { probe.style.width = probe.style.width === '1px' ? '2px' : '1px'; });
		next();
	};
	return {
		start,
		stop() {
			running = false;
			scroller().removeEventListener('wheel', onWheel);
			trace.turns = seenTurns.size;
			return trace;
		},
		turns: () => seenTurns.size,
		size() {
			const el = scroller();
			const text = [...el.querySelectorAll('[data-testid="harness-agent-message"], [data-testid="harness-user-message"], [data-testid="harness-traffic-message"]')];
			return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, screens: +(el.scrollHeight / el.clientHeight).toFixed(1), rows: el.querySelectorAll('[data-entry-id]').length, messages: text.length, nodes: el.querySelectorAll('*').length };
		},
		async open(title) {
			const find = () => [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.includes(title));
			while (!find()) await wait(200);
			const card = find();
			const from = performance.now();
			card.click();
			for (const button of document.querySelectorAll('button')) if (button.textContent.trim() === 'Got it') button.click();
			while (!scroller()?.querySelector('[data-entry-id]')) await new Promise((resolve) => requestAnimationFrame(resolve));
			const first = performance.now() - from;
			let height = -1;
			let since = performance.now();
			let longest = 0;
			let last = performance.now();
			while (performance.now() - since < 500) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
				longest = Math.max(longest, performance.now() - last);
				last = performance.now();
				if (scroller().scrollHeight !== height) { height = scroller().scrollHeight; since = last; }
			}
			return { first: Math.round(first), steady: Math.round(since - from), longest: Math.round(longest), ...this.size() };
		},
		key(key) {
			// A key the page is told about, then what the browser does for it: no driver here sends trusted keys to a scroller.
			const el = scroller();
			el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			const by = key === 'Home' ? el.scrollTop : el.clientHeight * 0.875;
			input += Math.min(by, el.scrollTop);
			el.scrollTop -= by;
		},
		middle() {
			const rect = scroller().getBoundingClientRect();
			return [rect.left + rect.width / 2, rect.top + rect.height / 2];
		},
		bar() {
			const rect = scroller().getBoundingClientRect();
			const { scrollHeight, clientHeight } = scroller();
			return { x: rect.right - 4, top: rect.top + 10, bottom: rect.bottom - Math.max(20, (clientHeight * clientHeight) / scrollHeight) / 2 };
		},
		stream(on) {
			clearInterval(window.__chatStream);
			const at = { projectId: '0da3f0a0-0000-4000-8000-000000000001', taskId: 'c0a75c01-0000-4000-8000-000000000001', runId: 'ffffffff-0000-4000-8000-000000000001' };
			const send = (event) => window.dispatchEvent(new CustomEvent('rpc:harnessConversationEvent', { detail: { ...at, ...event } }));
			if (!on) return send({ kind: 'turn-ended', outcome: 'settled' });
			send({ kind: 'turn-started', prompt: 'A synthetic prompt', at: new Date().toISOString() });
			let n = 0;
			window.__chatStream = setInterval(() => send({ kind: 'assistant-delta', delta: ++n % 40 === 0 ? '\\n\\n' : 'streamed words ' + n + ' ' }), 30);
		},
		previous() {
			document.querySelector('[data-testid="harness-own-previous"]')?.click();
		},
	};
})()`;
