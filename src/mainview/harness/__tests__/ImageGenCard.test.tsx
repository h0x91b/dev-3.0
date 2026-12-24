import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessImageGenResult } from "../../../shared/image-gen";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";

const request = vi.hoisted(() => ({ readHarnessGeneratedImage: vi.fn(), abortHarnessToolCall: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

installImmediateIntersectionObserver();

let serial = 0;
const image = () => ({ id: `img-${String(++serial).padStart(24, "0")}`, mimeType: "image/png", bytes: 11_830, width: 1024, height: 640 });
const card = (imageGen: HarnessImageGenResult | undefined, over: { args?: Record<string, unknown>; state?: "running" | "done"; text?: string } = {}) =>
	render(
		<I18nProvider>
			<ToolCardChain id="c1" name="image_gen" args={over.args ?? { prompt: "a lighthouse" }} result={over.state === "running" ? undefined : { text: over.text ?? "Image", isError: imageGen?.state !== "done", ...(imageGen ? { imageGen } : {}) }} state={over.state ?? "done"} projectId="p1" taskId="t1" abortTarget={{ runId: "r1", toolCallId: "c1" }} />
		</I18nProvider>,
	);

beforeEach(() => {
	request.readHarnessGeneratedImage.mockReset().mockResolvedValue({ dataUrl: "data:image/png;base64,aGk=" });
});

describe("ImageGenCard", () => {
	it("says it is running, can be stopped, and does not claim anything was sent yet", () => {
		card(undefined, { state: "running" });
		expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Generating the image…");
		expect(screen.getByTestId("image-gen-card").querySelector("button")).not.toBeNull();
		expect(screen.queryByTestId("image-gen-sent")).toBeNull();
	});

	it("shows the picture, what was sent, on which account, and where the original is", async () => {
		card({ state: "done", image: image(), inputs: ["one.png", "attachment:1"].map((name) => ({ name, sha256: "0".repeat(64) })), account: "ChatGPT Plus" }, { args: { prompt: "add a sun", images: ["one.png", "attachment:1"] } });
		expect((await screen.findByTestId("image-gen-open")).querySelector("img")?.src).toContain("data:image/png");
		expect(screen.getByTestId("image-gen-sent").textContent).toBe("Sent to OpenAI: the text and 2 images · On ChatGPT (Codex) · no email or team known · “ChatGPT Plus”");
		expect(screen.getByTestId("image-gen-sent").querySelector(".streamer-private")?.textContent).toBe("“ChatGPT Plus”");
		expect(screen.getByTestId("image-gen-sources").textContent).toBe("one.pngattachment:1");
		expect(screen.getByTestId("image-gen-card").textContent).toContain("Original kept in dev3's media library");
	});

	it("says what every new image costs: the plan's limits, or a bill to the company", () => {
		const { unmount } = card({ state: "done", image: image(), inputs: [], account: "Plus" });
		expect(screen.getByTestId("image-gen-billing").textContent).toBe("Counts against this ChatGPT subscription's limits");
		unmount();
		card({ state: "done", image: image(), inputs: [], account: "Work", workspace: true });
		expect(screen.getByTestId("image-gen-billing").textContent).toBe("Company workspace: this image may be billed to it");
	});

	it("says when the original is gone", async () => {
		request.readHarnessGeneratedImage.mockResolvedValue({ dataUrl: null });
		card({ state: "done", image: image(), inputs: [], account: "Plus" });
		expect(await screen.findByText("The original is no longer in dev3's media library.")).toBeTruthy();
	});

	it("marks a replayed image as not sent again", () => {
		card({ state: "done", image: image(), inputs: [], account: "Plus", replayed: true });
		expect(screen.getByText(/Nothing was sent a second time/)).toBeTruthy();
		expect(screen.queryByTestId("image-gen-billing")).toBeNull();
	});

	it("tells whether a failure may have cost something", () => {
		const { unmount } = card({ state: "failed", reason: "unknown", sent: true, account: "Plus" });
		expect(screen.getByRole("alert").textContent).toBe("No answer came back.It may still count against your limits or be billed. dev3 does not send it again.");
		unmount();
		card({ state: "failed", reason: "account", sent: false });
		expect(screen.getByRole("alert").textContent).toContain("Nothing was sent.");
		expect(screen.queryByTestId("image-gen-sent")).toBeNull();
	});

	it("names the reset time of a limit", () => {
		card({ state: "failed", reason: "limit", sent: true, resetsAt: 1_800_000_000 });
		expect(screen.getByRole("alert").textContent).toMatch(/It resets Jan 1\d/);
	});

	it("leaves a result without its own details to the ordinary card", () => {
		card(undefined, { text: "Validation failed" });
		expect(screen.queryByTestId("image-gen-card")).toBeNull();
	});
});
