import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["prompt-images"]);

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
