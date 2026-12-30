/** A background command as a terminal prints it. */
export interface NamedCommand {
	name: string;
	elapsedMs: number;
	/** Its task's number and title; null once the task is gone. */
	task: string | null;
}

const minutes = (ms: number): string => (ms < 60_000 ? "under 1 min" : `${Math.floor(ms / 60_000)} min`);

const plain = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

export const commandLines = (commands: readonly NamedCommand[]): string =>
	commands.map(({ name, elapsedMs, task }) => `  - ${plain(name)} (${minutes(elapsedMs)})${task ? `, ${plain(task)}` : ""}`).join("\n");
