/**
 * A second dev3 process changing one shared task: `bun board-writer-process.ts <projectJson> <taskId> <count> <mode>`.
 * `alternate` waits for the parent's `P<i>` before writing its own `C<i>`; `concurrent` writes as fast as it can.
 */
import { loadTasks, updateTaskWith } from "../../data";

const [projectJson, taskId, count, mode] = process.argv.slice(2);
const project = JSON.parse(projectJson);
for (let i = 0; i < Number(count); i++) {
	while (mode === "alternate" && !(await loadTasks(project)).find((task) => task.id === taskId)?.description.endsWith(`P${i}`)) await Bun.sleep(2);
	await updateTaskWith(project, taskId, (task) => ({ updates: { description: `${task.description} C${i}` }, result: null }));
}
