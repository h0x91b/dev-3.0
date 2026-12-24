/** A running tool's output tail is pushed at most this often. */
export const TOOL_PROGRESS_MS = 250;

/** Pushes each running tool's output tail at most every `TOOL_PROGRESS_MS`, the newest one last. */
export class ToolProgress {
	private tools = new Map<string, { sentAt: number; tail: string | null; timer: ReturnType<typeof setTimeout> | null }>();

	constructor(private send: (toolCallId: string, tail: string) => void) {}

	update(toolCallId: string, tail: string): void {
		if (!tail) return;
		const tool = this.tools.get(toolCallId) ?? { sentAt: 0, tail: null, timer: null };
		this.tools.set(toolCallId, tool);
		tool.tail = tail;
		const wait = tool.sentAt + TOOL_PROGRESS_MS - Date.now();
		if (wait <= 0) this.flush(toolCallId);
		else tool.timer ??= setTimeout(() => this.flush(toolCallId), wait);
	}

	private flush(toolCallId: string): void {
		const tool = this.tools.get(toolCallId);
		if (!tool) return;
		if (tool.timer) clearTimeout(tool.timer);
		tool.timer = null;
		if (tool.tail === null) return;
		const tail = tool.tail;
		tool.tail = null;
		tool.sentAt = Date.now();
		this.send(toolCallId, tail);
	}

	/** The tool ended: its result replaces whatever tail was still waiting. */
	end(toolCallId: string): void {
		const tool = this.tools.get(toolCallId);
		if (tool?.timer) clearTimeout(tool.timer);
		this.tools.delete(toolCallId);
	}

	close(): void {
		for (const id of [...this.tools.keys()]) this.end(id);
	}
}
