// A block whose buttons answer the agent (extension API 1.5.0), in one prebuilt ESM file — no build step.
// The agent writes a ```pick fence: the question after the language, then one choice per line, "label" or "label | file".
import { createElement as h, useEffect, useState } from "react";

const CSS = `
.p1 { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); }
.p1-q { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: rgb(var(--text-primary)); }
.p1-c { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 12px; border-radius: 10px; background: rgb(var(--surface-raised)); box-shadow: 0 0 0 1px rgb(var(--border-default) / 0.7); }
.p1-c[data-picked="true"] { box-shadow: 0 0 0 2px rgb(var(--accent)); }
.p1-l { font-size: 13px; overflow-wrap: anywhere; color: rgb(var(--text-primary)); }
.p1-c img, .p1-c audio { width: 100%; max-width: 100%; border-radius: 6px; }
.p1-b { min-height: 36px; margin-top: auto; padding: 0 12px; border: 0; border-radius: 6px; font: 600 13px inherit; cursor: pointer; color: rgb(var(--text-primary)); background: rgb(var(--accent) / 0.2); }
.p1-b:hover:not(:disabled) { background: rgb(var(--accent) / 0.32); }
.p1-b:disabled { cursor: default; opacity: 0.55; }
`;

const SOUND = /\.(mp3|wav|ogg|m4a|flac)$/i;

/** A picture or a sound of the task's worktree. `mediaUrl` gives null for anything else. */
function Preview({ file, label, mediaUrl }) {
	const [url, setUrl] = useState(null);
	useEffect(() => {
		let shown = true;
		mediaUrl(file).then((found) => shown && setUrl(found));
		return () => {
			shown = false;
		};
	}, [file, mediaUrl]);
	if (!url) return null;
	return SOUND.test(file) ? h("audio", { src: url, controls: true, preload: "metadata", "aria-label": label }) : h("img", { src: url, alt: label });
}

function Choices({ question, choices, reply, canReply, mediaUrl }) {
	const [picked, setPicked] = useState(null);
	const [sending, setSending] = useState(false);
	const pick = async ({ label, file }) => {
		setSending(true);
		// Called at once, in the click itself. The text says what it is about: the block may be pressed much later.
		const result = await reply(`I take this one: ${label}${file ? ` (${file})` : ""}${question ? `\nFor: ${question}` : ""}`);
		setSending(false);
		if (result.sent) setPicked(label);
	};
	return h(
		"div",
		null,
		h("style", null, CSS),
		question && h("p", { className: "p1-q" }, question),
		h(
			"div",
			{ className: "p1", role: "list" },
			choices.map((choice) =>
				h(
					"div",
					{ key: choice.label, className: "p1-c", role: "listitem", "data-picked": picked === choice.label },
					h("span", { className: "p1-l" }, choice.label),
					choice.file && h(Preview, { file: choice.file, label: choice.label, mediaUrl }),
					h("button", { type: "button", className: "p1-b", disabled: !canReply || sending, onClick: () => pick(choice), "aria-label": `I take this one: ${choice.label}` }, picked === choice.label ? "Taken" : "I take this one"),
				),
			),
		),
	);
}

export default {
	name: "pick-one",
	inject: ["harnessMarkdownBlocks"],
	apply(ctx) {
		ctx.harnessMarkdownBlocks.register({
			id: "pick-one:choices",
			languages: ["pick"],
			render(block) {
				if (!block.complete) return null;
				const choices = block.code.split("\n").flatMap((line) => {
					const [label, file] = line.split("|").map((part) => part.trim());
					return label ? [{ label, file }] : [];
				});
				if (choices.length === 0) return null;
				return h(Choices, { question: block.meta, choices, reply: block.reply, canReply: block.canReply, mediaUrl: block.mediaUrl });
			},
		});
	},
};
