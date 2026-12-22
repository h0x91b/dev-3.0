import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { confirm } from "../../confirm";
import { useTaskSessionController } from "../useTaskSession";

vi.mock("../../confirm", () => ({ confirm: vi.fn().mockResolvedValue(false) }));
vi.mock("../../rpc", () => ({ api: { request: { hibernateTask: vi.fn() } } }));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;
const project = { id: "p1" } as Project;

describe("the header's Hibernate", () => {
	it("tells a dev3 task what it keeps, and a terminal task what it loses", async () => {
		for (const [agentId, text] of [["builtin-dev3", "messages from other agents wait until you wake it or write to it"], ["builtin-claude", "terminal"]] as const) {
			const task = { id: "t1", title: "T", agentId, sessionState: null } as unknown as Task;
			const { result } = renderHook(() => useTaskSessionController({ task, project, dispatch: vi.fn() }), { wrapper });
			await act(() => result.current.hibernate());
			expect(vi.mocked(confirm).mock.lastCall?.[0].message).toContain(text);
		}
	});
});
