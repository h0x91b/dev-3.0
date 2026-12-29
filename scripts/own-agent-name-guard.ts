import { spawnSync } from "../src/bun/spawn";
import { OWN_AGENT_FORMER_NAME, OWN_AGENT_NAME } from "../src/shared/own-agent-name";

/** Stored and sent as this exact value: the agent family of a vent and of a counted failure. */
const VALUES = ["src/shared/vents.ts", "src/cli/failure-exit.ts", "src/cli/commands/failure-stats.ts"];

/** Texts that spell the built-in agent's name out instead of reading it, so that a rename would miss them. Comments and tests may. */
export function ownAgentNameFindings(root: string): string[] {
	const paths = ["src/*.ts", "src/*.tsx", ":!*__tests__*", ":!src/shared/own-agent-name.ts", ":!src/shared/extension-types", ...VALUES.map((file) => `:!${file}`)];
	const found = spawnSync(["git", "grep", "-n", "--untracked", "-F", "-e", OWN_AGENT_NAME, "-e", OWN_AGENT_FORMER_NAME, "--", ...paths], { cwd: root });
	return found.stdout.toString().split("\n").flatMap((line) => {
		const [, place, code] = /^(.+?:\d+):\s*(.*)$/.exec(line) ?? [];
		const text = !code || /^(\/\/|\/?\*|\{\/\*)/.test(code) ? "" : code.replace(/\s\/[/*] .*$/, "");
		const name = [OWN_AGENT_NAME, OWN_AGENT_FORMER_NAME].find((each) => text.includes(each));
		if (!name) return [];
		return [`${place}: write \${OWN_AGENT_NAME} (src/shared/own-agent-name.ts), not "${name}"`];
	});
}
