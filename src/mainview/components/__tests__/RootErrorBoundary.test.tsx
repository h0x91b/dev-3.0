import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RootErrorBoundary from "../RootErrorBoundary";
import { __resetDiagnosticsForTests } from "../../diagnostics";

const logRendererError = vi.fn().mockResolvedValue(undefined);
vi.mock("../../rpc", () => ({
	isElectrobun: false,
	getRpcConnectionState: () => "connected",
	reconnectRpc: vi.fn(),
	api: { request: { logRendererError: (...a: unknown[]) => logRendererError(...a) } },
}));

function Boom(): never {
	throw new Error("kaboom");
}

beforeEach(() => {
	__resetDiagnosticsForTests();
	logRendererError.mockClear();
	// React logs caught boundary errors to console.error — silence the expected noise.
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("RootErrorBoundary", () => {
	it("shows the fallback and the error message when a child throws", () => {
		render(
			<RootErrorBoundary>
				<Boom />
			</RootErrorBoundary>,
		);
		expect(screen.getByText("Something went wrong")).toBeInTheDocument();
		// "kaboom" appears both in the error block and in the recent-diagnostics list.
		expect(screen.getAllByText("kaboom").length).toBeGreaterThanOrEqual(1);
		expect(screen.getByRole("button", { name: "Reload app" })).toBeInTheDocument();
	});
});
