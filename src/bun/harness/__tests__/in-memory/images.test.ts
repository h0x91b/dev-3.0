import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["prompt-images", "image-refusal"]);

it("goes on without an image the provider refused, for that model only, and unsticks a chat an older build left on the refusal", () => {
	type Sent = { image: boolean; leftOut: boolean }[];
	const out = output<Record<"fresh" | "next" | "attached" | "stuck" | "other", { outcome: string; sent: Sent; states?: string[] }> & { stored: boolean }>("image-refusal");
	const none = { image: false, leftOut: false };
	const leftOut = { image: false, leftOut: true };
	// The read, the refused call with the image, then one retry with a note in the image's place (the fake reads again).
	expect(out.fresh).toMatchObject({ outcome: "settled", sent: [none, { image: true, leftOut: false }, leftOut, leftOut] });
	// The refusal dev3 answers itself never marks the run blocked, which would stop its automatic recovery later.
	expect(out.fresh.states).toContain("attempt");
	expect(out.fresh.states).not.toContain("blocked");
	expect(out.fresh.states).not.toContain("failed");
	// From then on the model never gets an image in this chat: no second refusal.
	expect(out.next).toEqual({ outcome: "settled", sent: [leftOut, leftOut] });
	// A refused attachment, before anything ran: first the attempt, never a partial mark that would stop recovery. The
	// screenshot the model then reads is a new question to the provider: one more refusal, and no tool image after it.
	expect(out.attached).toEqual({ outcome: "settled", sent: [{ image: true, leftOut: false }, leftOut, { image: true, leftOut: true }, leftOut, leftOut], states: ["attempt", "partial", "attempt", "completed"] });
	expect(out.stuck).toEqual({ outcome: "settled", sent: [leftOut, leftOut] });
	expect(out.other).toEqual({ outcome: "settled", sent: [{ image: true, leftOut: false }] });
	// The user's history keeps the image.
	expect(out.stored).toBe(true);
});

it("sends an image the user attaches after a refusal, whichever image was refused, and tells the user what was left out (review 2864)", () => {
	type Notice = { attached: boolean; returned: boolean; toolImages: boolean };
	type Later = { refused: { outcome: string; requests: number; retries: number }; told: Notice[]; valid: { outcome: string; sent: boolean[]; others: boolean }; toldAfter: Notice[] };
	const out = output<{ stuckTold: Notice[]; steered: { lastText: string }; counted: unknown; compacted: unknown; later: Record<"afterTool" | "afterWebp" | "afterSize" | "afterWrapped", Later> }>("image-refusal");
	const valid = { outcome: "settled", sent: [true], others: false };
	const tool = [{ attached: false, returned: true, toolImages: true }];
	const attached = [{ attached: true, returned: false, toolImages: false }];
	// The read, the refused call, the retry without its image.
	expect(out.later.afterTool).toEqual({ refused: { outcome: "settled", requests: 3, retries: 0 }, told: tool, valid, toldAfter: tool });
	for (const later of [out.later.afterWebp, out.later.afterSize, out.later.afterWrapped]) {
		expect(later).toEqual({ refused: { outcome: "settled", requests: 2, retries: 0 }, told: attached, valid, toldAfter: attached });
	}
	// A chat an older build left on the refusal: the next message says it too.
	expect(out.stuckTold).toEqual(tool);
	// A steer that waits while the provider refuses: one next call takes both, and the user is still told.
	const none = { image: false, leftOut: false };
	expect(out.steered).toMatchObject({ outcome: "settled", sent: [none, { image: true, leftOut: false }, { image: false, leftOut: true }], rows: ["user", "assistant", "assistant", "user", "images-left-out", "assistant"] });
	expect(out.counted).toEqual([[true, false, false], [false, true, false], [false, false, true]].map((last) => ({ outcome: "settled", last })));
	// The attachment goes, the tool image stays out, and nothing is refused again.
	expect(out.compacted).toEqual({ outcome: "settled", sent: [[true, false]] });
	expect(out.steered.lastText).toContain("done after");
});

it("sends a user's attached image to a model that reads images, and pi's note in its place to one that does not (A1)", () => {
	const out = output<{ data: string; vision: string; visionRaw: string[]; blind: string; blindRaw: string[]; users: unknown[]; blindUsers: unknown[]; stored: boolean; tallNoted: boolean; tallUsers: unknown[] }>("prompt-images");
	expect(out.vision).toBe("settled");
	const visionUser = out.visionRaw.find((message) => message.includes("what is this")) ?? "";
	expect(visionUser).toContain(`data:image/png;base64,${out.data}`);
	expect(out.blind).toBe("settled");
	expect(out.blindRaw.join("\n")).not.toContain(out.data);
	expect(out.blindRaw.join("\n")).toContain("image omitted");
	// pi keeps the bytes in the session; the transcript the view reads names the image and its size only.
	expect(out.stored).toBe(true);
	const image = { index: 0, mimeType: "image/png", bytes: Buffer.from(out.data, "base64").length, width: 8, height: 8 };
	expect(out.users).toEqual([{ text: "what is this", images: [image] }]);
	expect(out.blindUsers).toEqual([{ text: "", images: [image] }]);
	// pi notes a resize inside the stored prompt: the view shows, and matches by, the words the user sent.
	expect(out.tallNoted).toBe(true);
	expect(out.tallUsers).toEqual([{ text: "a tall one", sizes: [2000, 8] }]);
});
