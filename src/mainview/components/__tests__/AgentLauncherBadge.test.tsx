import { render, screen } from "@testing-library/react";
import type { CodingAgent } from "../../../shared/types";
import AgentLauncherBadge, { resolveAgentLauncherIcon } from "../AgentLauncherBadge";
import { ClaudeIcon, CodexIcon, CopilotIcon, CursorIcon, Dev3Icon, GeminiIcon, OpenCodeIcon } from "../agent-launcher-icons";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import { taskCardAgent } from "../../utils/taskCardAgent";

const agent = (id: string, name: string, baseCommand = name.toLowerCase()): CodingAgent => ({
	id,
	name,
	baseCommand,
	configurations: [],
});

describe("AgentLauncherBadge", () => {
	it.each([
		[agent("builtin-claude", "Claude"), ClaudeIcon],
		[agent("builtin-codex", "Codex"), CodexIcon],
		[agent("builtin-gemini", "Gemini"), GeminiIcon],
		[agent("builtin-cursor", "Cursor", "cursor-agent"), CursorIcon],
		[agent("builtin-opencode", "OpenCode"), OpenCodeIcon],
		[agent("builtin-copilot", "Copilot"), CopilotIcon],
		[agent("custom-1", "My Claude wrapper", "my-wrapper"), ClaudeIcon],
		[DEV3_AGENT, Dev3Icon],
	])("resolves %o to its brand mark", (a, icon) => {
		expect(resolveAgentLauncherIcon(a)).toBe(icon);
	});

	it("renders nothing for an agent without a known brand", () => {
		const { container } = render(<AgentLauncherBadge agent={agent("custom-2", "Aider", "aider")} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("labels the badge with the agent name and sizes the mark", () => {
		const { container } = render(<AgentLauncherBadge agent={agent("builtin-claude", "Claude")} size={12} />);
		expect(screen.getByRole("img", { name: "Claude" })).toBeInTheDocument();
		const svg = container.querySelector("svg");
		expect(svg).toHaveAttribute("width", "12");
		expect(svg).toHaveAttribute("height", "12");
	});

	it("gives every gradient mark its own ids so two badges never share a fill", () => {
		const codex = agent("builtin-codex", "Codex");
		const { container } = render(
			<>
				<AgentLauncherBadge agent={codex} />
				<AgentLauncherBadge agent={codex} />
			</>,
		);
		const ids = [...container.querySelectorAll("linearGradient")].map((g) => g.id);
		expect(ids).toHaveLength(2);
		expect(new Set(ids).size).toBe(2);
		for (const id of ids) expect(container.querySelector(`path[fill="url(#${id})"]`)).not.toBeNull();
	});

	it("names a dev3 variant by its mode and the model it was launched with", () => {
		const task = { agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/claude-sonnet-5", worktreePath: null, sessionState: undefined };
		const card = taskCardAgent(task, [DEV3_AGENT]);
		expect(card.hasLauncherIcon).toBe(true);
		expect(card.configLabel).toBe("Never ask · claude-sonnet-5");
		expect(taskCardAgent({ ...task, configId: "dev3-ask-changes" }, [DEV3_AGENT]).configLabel).toBe("Ask before changing tools");
	});

	it("names the mode a chat on someone else's code really runs in", () => {
		const never = "dev3-never-ask|model=mock/x";
		const task = { agentId: DEV3_AGENT.id, configId: never, worktreePath: "/wt", sessionState: undefined, status: "review-by-user" as const, foreignCode: true };
		const label = (over: object) => taskCardAgent({ ...task, ...over }, [DEV3_AGENT]).configLabel;
		expect(label({})).toBe("Ask before changing tools · x");
		expect(label({ foreignBypass: true })).toBe("Never ask · x");
		expect(label({ status: "todo" })).toBe("Never ask · x");
		// A chat that took over from the terminal answers for itself, not for the task's own record.
		const chat = { id: "c1", configId: never, accountId: "a", accountLabel: "A" };
		expect(label({ agentId: "builtin-claude", primaryChatId: "c1", harnessChats: [chat], foreignBypass: true })).toBe("Ask before changing tools · x");
		expect(label({ agentId: "builtin-claude", primaryChatId: "c1", harnessChats: [{ ...chat, foreignBypass: true }] })).toBe("Never ask · x");
	});
});
