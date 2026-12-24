/**
 * Runs every case of `codex-images-contract.ts` through dev3's own service under Bun, against a receiver on 127.0.0.1, then reads
 * the result again as a restarted dev3 would.
 *
 *   bun image-gen-contract-driver.ts <workDir>   → <workDir>/contract.json (with HOME=<workDir>/home)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseImageGenResult } from "../../../../shared/image-gen";
import { ImageGenService } from "../../image-gen-service";
import { readImageGenJournal } from "../../image-gen-store";
import { CONTRACT, TINY_PNG } from "./codex-images-contract";
import { startImagesReceiver } from "./fake-images";

const [workDir] = process.argv.slice(2);
const home = join(workDir, "home");
if (process.env.HOME !== home) throw new Error(`run with HOME=${home}`);
const dev3Home = join(home, ".dev3.0");
const worktreePath = join(workDir, "worktree");
for (const dir of [dev3Home, worktreePath]) mkdirSync(dir, { recursive: true });
writeFileSync(join(worktreePath, "attached.png"), Buffer.from(TINY_PNG, "base64"));

/** The token is the one of imagegen_extension.rs; the account id is made up. */
const SIGN_IN = { token: "access-chatgpt", accountId: "account-123" };
let current = CONTRACT[0];
const receiver = await startImagesReceiver(() => current.reply);
const open = () =>
	new ImageGenService({
		baseUrl: receiver.baseUrl, dev3Home,
		setting: async () => ({ enabled: true, accountId: "synthetic" }), changeSetting: async (change) => void change({ enabled: true, accountId: "synthetic" }),
		accounts: async () => [{ id: "synthetic", label: "Synthetic", email: null, ...(current.name === "generate-opaque" ? { workspace: true as const } : {}) }], signIn: async () => SIGN_IN,
	}).host({ projectId: "p", taskId: "t" });

const results = [];
for (current of CONTRACT) {
	const turn = { runId: crypto.randomUUID(), worktreePath, dir: join(workDir, "chats", current.name), attachments: [] };
	const call = { toolCallId: "call-1", prompt: current.prompt, ...(current.edit ? { images: ["attached.png"] } : {}), ...(current.transparentBackground !== undefined ? { transparentBackground: current.transparentBackground } : {}) };
	const from = receiver.calls.length;
	const reply = await open().call(turn, call, new AbortController().signal);
	const again = await open().call(turn, call, new AbortController().signal);
	const [journal] = readImageGenJournal(turn.dir);
	const original = journal.state === "done" ? /Original: (.+?\.png)\./.exec(reply.text)?.[1] : undefined;
	results.push({
		name: current.name, turnId: turn.runId, requests: receiver.calls.slice(from).map(({ path, headers, body }) => ({ path, headers, body })),
		result: parseImageGenResult(reply.result), text: reply.text, image: reply.image?.data ?? null, again: again.result, journal,
		sidecar: original ? JSON.parse(readFileSync(original.replace(/png$/, "json"), "utf8")) : null,
	});
}
receiver.stop();
writeFileSync(join(workDir, "contract.json"), JSON.stringify(results));
process.exit(0);
