/** Reads GitHub workflow files as text: `yaml` is not a declared dependency. */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.github/workflows");

/** A Windows checkout has CRLF line ends, which every pattern below would miss. */
export const readWorkflow = (file: string) => readFileSync(join(DIR, file), "utf8").replaceAll("\r\n", "\n");
export const workflowFiles = () => readdirSync(DIR).filter((file) => /\.ya?ml$/.test(file));

const withoutComments = (yaml: string) => yaml.split(/\r?\n/).filter((line) => !line.trim().startsWith("#")).join("\n");

/** Job name → its block, comments dropped. */
export function workflowJobs(yaml: string): Map<string, string> {
	const start = yaml.search(/^jobs:$/m);
	if (start < 0) throw new Error("the workflow has no top-level `jobs:` key");
	const blocks = withoutComments(yaml.slice(start)).split(/^ {2}(?=[A-Za-z0-9_-]+:\s*$)/m).slice(1);
	return new Map(blocks.map((block) => [block.slice(0, block.indexOf(":")), block.slice(block.indexOf("\n") + 1)]));
}

/** Steps of one job block, each starting at its first key. */
export const jobSteps = (job: string) => job.split(/^ {6}- /m).slice(1);

/** The `run:` script of one named step, dedented the way YAML hands it to the shell. */
export function stepScript(yaml: string, name: string): string {
	const step = yaml.split(/^ {6}- /m).find((block) => block.startsWith(`name: ${name}\n`));
	if (!step) throw new Error(`no step named "${name}"`);
	const block = /^ {8}run: \|\n((?: {10}.*\n|\s*\n)+)/m.exec(`${step}\n`)?.[1];
	const script = block ? block.replace(/^ {10}/gm, "") : /^ {8}run: (.+)$/m.exec(step)?.[1];
	if (!script) throw new Error(`step "${name}" has no run script`);
	return script;
}
