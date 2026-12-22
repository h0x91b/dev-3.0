/** Plays the scenario on a disposable store and writes the evidence and a self-contained page. See README.md. */
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { requireSandbox } from "./sandbox";

// Checked before anything that resolves a data root is imported.
const root = requireSandbox();
const { handleToolCall, codexAdapter } = await import("./adapters");
const { answerToMarkdown, composeAnswer, countWords } = await import("./answer");
const { formatDigest } = await import("./profile");
const { DEMO_NOW, playScenario, QUEUE_ANSWER } = await import("./scenario");
const { openProfileStore } = await import("./store");

const out = join(root, "out");
mkdirSync(out, { recursive: true });

const pendingStore = openProfileStore(join(root, "store-pending"));
await pendingStore.reset(false);
await playScenario(pendingStore, { confirm: false });
const store = openProfileStore(join(root, "store-confirmed"));
await store.reset(false);
const trace = await playScenario(store, { confirm: true });

const caller = { agent: codexAdapter.name, task: "Demo task 107", identified: true, foreignCode: false };
const wire = codexAdapter.encodeCall({ id: "final", name: "profile_read", input: { domain: "databases" } });
const digest = codexAdapter.decodeReply(await handleToolCall(store, codexAdapter, wire, caller, DEMO_NOW));
const neutral = composeAnswer(QUEUE_ANSWER, formatDigest(null));
const adapted = composeAnswer(QUEUE_ANSWER, digest);

writeFileSync(join(out, "before.md"), `${answerToMarkdown(neutral)}\n`);
writeFileSync(join(out, "after.md"), `${answerToMarkdown(adapted)}\n`);
writeFileSync(join(out, "evidence.json"), `${JSON.stringify({
	root, storeMode: (statSync(join(root, "store-confirmed")).mode & 0o777).toString(8),
	digest, digestBytes: Buffer.byteLength(digest),
	words: { neutral: countWords(neutral), adapted: countWords(adapted) }, changes: adapted.changes, trace, state: await store.load(),
}, null, "\t")}\n`);

const built = await Bun.build({ entrypoints: [join(import.meta.dir, "page/page.ts")], target: "browser", format: "iife", minify: true });
if (!built.success) throw new AggregateError(built.logs, "page build failed");
const seed = JSON.stringify(await pendingStore.load()).replaceAll("<", "\\u003c");
const kit = resolve(import.meta.dir, "../../../assets/artifact-template");
const html = readFileSync(join(import.meta.dir, "page/index.html"), "utf8")
	.replace("/*KIT*/", () => readFileSync(join(kit, "app.css"), "utf8"))
	.replace("/*PAGE*/", () => readFileSync(join(import.meta.dir, "page/page.css"), "utf8"))
	.replace("/*SEED*/", () => `window.__PROFILE_SEED__=${seed};`);
const script = (await built.outputs[0].text()).replaceAll("</script", "<\\/script");
writeFileSync(join(out, "index.html"), html.replace("/*SCRIPT*/", () => script));
cpSync(join(kit, "dev3-icon.png"), join(out, "dev3-icon.png"));
console.log(JSON.stringify({ out, digestBytes: Buffer.byteLength(digest), neutral: countWords(neutral), adapted: countWords(adapted) }));
