/**
 * The host side of `image_gen`: checks the user's setting and account, reads the named images, sends one request and keeps
 * the original. Rules and what stays unproven: decisions/2026/12/24/image-gen-on-chatgpt-subscription.md.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { accountOwnName } from "../../shared/harness-account-label";
import { GENERATED_IMAGE_ID, type HarnessGeneratedImage, type HarnessImageGenAccount, type HarnessImageGenFailure, type HarnessImageGenSetting, type HarnessImageGenView, imageGenView, MAX_IMAGE_GEN_PROMPT_CHARS, MAX_IMAGE_GEN_SOURCES } from "../../shared/image-gen";
import { removedChatImage } from "./chat-images";
import { base64Bytes, imageDimensions } from "./image-size";
import { IMAGE_MODEL, type ImageGenSignIn, type ImagesAnswer, imageServiceUrl, requestImage } from "./image-gen-api";
import { appendImageGenJournal, generatedImagePath, type ImageGenRecord, isGeneratedImageType, mediaLibraryDir, readGeneratedImage, readImageGenJournal, sessionHasImage, storeGeneratedImage } from "./image-gen-store";
import type { HarnessImageGenCall, HarnessImageGenHost, HarnessImageGenReply, HarnessImageGenTurn } from "./image-gen-tool";
import { imageMimeOf, worktreeFile } from "./worktree-image";

/** One source image, and all of a request's together. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCES_BYTES = 40 * 1024 * 1024;

export interface ImageGenServiceDeps {
	/** Checked at once and again before every request (`imageServiceUrl`). */
	baseUrl: string;
	dev3Home: string;
	setting: () => Promise<HarnessImageGenSetting | undefined>;
	/** One locked read and write; null changes nothing. */
	changeSetting: (change: (current: HarnessImageGenSetting | undefined) => HarnessImageGenSetting | null) => Promise<void>;
	accounts: () => Promise<HarnessImageGenAccount[]>;
	/** The account's own ChatGPT sign-in, renewed if it has to be, when a request is about to leave; null when it has none. Never an API key. */
	signIn: (accountId: string) => Promise<ImageGenSignIn | null>;
	now?: () => number;
	timeoutMs?: number;
}

class Refusal extends Error {
	constructor(readonly reason: HarnessImageGenFailure, message: string) {
		super(message);
	}
}

const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
type RecordHead = "at" | "key" | "fingerprint" | "runId";
type RecordBody<T = ImageGenRecord> = T extends unknown ? Omit<T, RecordHead> : never;
type Refused = Extract<ImagesAnswer, { ok: false }>;

const SENT_NOTE = "It may already have counted against the subscription's image limit. Do not call image_gen again for it, reworded or not: tell the user. Only if they then ask for the image again, call it with a prompt that differs.";

/** The account as the agent hears of it: the user's own name for it, never an email or a team. */
const called = (account: HarnessImageGenAccount): string => {
	const name = accountOwnName(account);
	return name && !name.includes("@") ? ` “${name}”` : "";
};

const OFF = "image generation is off. Only the user can turn it on, in Settings";

export class ImageGenService {
	readonly library: string;
	/** Requests in progress, by conversation and call: a repeated call joins the first. */
	private readonly inFlight = new Map<string, Promise<HarnessImageGenReply>>();
	/** Images this process handed to a turn: a later identical request is a new wish, not a replay. */
	private readonly handed = new Set<string>();

	constructor(private readonly deps: ImageGenServiceDeps) {
		imageServiceUrl(deps.baseUrl);
		this.library = mediaLibraryDir(deps.dev3Home);
	}

	async view(): Promise<HarnessImageGenView> {
		return imageGenView(await this.deps.setting(), await this.deps.accounts());
	}

	/** The user's own change: an account that cannot generate is refused, and enabling stores exactly the account it names. */
	async change(next: { enabled: boolean; accountId: string | null }): Promise<HarnessImageGenView> {
		const accounts = await this.deps.accounts();
		const account = accounts.find((each) => each.id === next.accountId);
		if (next.enabled && (!account || account.unusable)) throw new Error("Pick a ChatGPT subscription that can generate images first");
		await this.deps.changeSetting((current) => {
			// Turning it off always works, and keeps a pick that is gone: forgetting it would let the next enable suggest another.
			if (next.accountId !== null && !account && next.accountId !== current?.accountId) throw new Error("That account is not in dev3 any more");
			const accountId = next.accountId ?? current?.accountId;
			return { enabled: next.enabled, ...(accountId ? { accountId } : {}) };
		});
		return this.view();
	}

	readImage(id: string): { bytes: Buffer; mimeType: string; path: string } | null {
		return readGeneratedImage(this.library, id);
	}

	/** One conversation's side of the tool. */
	host(ids: { projectId: string; taskId: string }): HarnessImageGenHost {
		return {
			enabled: async () => (await this.deps.setting())?.enabled !== false && (await this.deps.accounts()).some((account) => !account.unusable),
			call: (turn, call, signal) => {
				const key = `${turn.runId}:${call.toolCallId}`;
				const slot = JSON.stringify([turn.dir, key, call]);
				const running = this.inFlight.get(slot);
				if (running) return running;
				const work = this.run(ids, turn, call, key, signal).finally(() => this.inFlight.delete(slot));
				this.inFlight.set(slot, work);
				return work;
			},
		};
	}

	private async run(ids: { projectId: string; taskId: string }, turn: HarnessImageGenTurn, call: HarnessImageGenCall, key: string, signal: AbortSignal): Promise<HarnessImageGenReply> {
		let account: HarnessImageGenAccount | undefined;
		const failed = (reason: HarnessImageGenFailure, text: string, sent: boolean, limit: Pick<Refused, "limitId" | "resetsAt"> = {}): HarnessImageGenReply => ({
			result: { state: "failed", reason, sent, ...(account ? { account: account.label, accountId: account.id } : {}), ...limit },
			text: `No image: ${text}`,
		});
		try {
			account = await this.account();
			const prompt = typeof call.prompt === "string" ? call.prompt : "";
			if (!prompt.trim() || prompt.length > MAX_IMAGE_GEN_PROMPT_CHARS) throw new Refusal("invalid", "the prompt is empty or too long");
			if (call.transparentBackground !== undefined && typeof call.transparentBackground !== "boolean") throw new Refusal("invalid", "transparentBackground is true or false");
			const journal = readImageGenJournal(turn.dir);
			const sources = await this.sources(turn, call.images, journal);
			const transparentBackground = call.transparentBackground === true;
			const inputs = sources.map(({ name, bytes }) => ({ name, sha256: sha256(bytes) }));
			const fingerprint = sha256(JSON.stringify([prompt.trim(), transparentBackground, inputs.map((input) => input.sha256)]));
			const before = this.before(turn, key, fingerprint, journal);
			if (before) return before;
			const signIn = await this.deps.signIn(account.id);
			if (!signIn) throw new Refusal("account", `the ChatGPT account${called(account)} is signed out, or its sign-in does not say which ChatGPT account it is. The user has to sign in or pick another one in Settings`);
			await this.settle(account.id);
			if (signal.aborted) return failed("cancelled", "the call was stopped before anything was sent", false);

			const record = (state: RecordBody) =>
				appendImageGenJournal(turn.dir, { at: this.at(), key, fingerprint, runId: turn.runId, ...state } as ImageGenRecord);
			// On disk before the request leaves. Not written: not sent.
			record({ state: "sent", accountId: account.id });
			const answer = await requestImage(this.deps.baseUrl, signIn, { prompt, transparentBackground, images: sources.map((source) => `data:${source.mimeType};base64,${source.bytes.toString("base64")}`), turnId: turn.runId }, signal, this.deps.timeoutMs);
			if (!answer.ok) {
				const { reason, limitId, resetsAt } = answer;
				const limit = { ...(limitId ? { limitId } : {}), ...(resetsAt ? { resetsAt } : {}) };
				record({ state: "failed", reason, ...limit, ...(answer.requestId ? { requestId: answer.requestId } : {}) });
				return failed(reason, this.why(answer, called(account)), true, limit);
			}
			const { transparentBackground: transparent, generationId, requestId, metadata } = answer;
			const origin = { ...(transparent !== undefined ? { transparentBackground: transparent } : {}), ...(generationId ? { generationId } : {}) };
			const id = requestId ? { requestId } : {};
			const bytes = Buffer.from(answer.data, "base64");
			const mimeType = imageMimeOf(bytes);
			if (!isGeneratedImageType(mimeType) || bytes.length !== base64Bytes(answer.data)) {
				record({ state: "failed", reason: "failed", ...id });
				return failed("failed", `the service answered with something that is not an image. ${SENT_NOTE}`, true);
			}
			const image: HarnessGeneratedImage = { id: `img-${randomBytes(12).toString("hex")}`, mimeType, bytes: bytes.length, ...(imageDimensions(bytes) ?? {}) };
			storeGeneratedImage(this.library, image, bytes, { createdAt: this.at(), prompt, inputs, ...origin, ...id, metadata, ...ids, model: IMAGE_MODEL });
			const done = { state: "done" as const, image, inputs, account: account.label, accountId: account.id, ...(account.workspace ? { workspace: true as const } : {}), ...origin, ...id };
			record(done);
			return this.done(done, false);
		} catch (error) {
			if (error instanceof Refusal) return failed(error.reason, error.message, false);
			// After `sent` this leaves the journal saying so: an identical request is refused, never repeated.
			const sent = readImageGenJournal(turn.dir).some((entry) => entry.key === key);
			return failed(sent ? "unknown" : "failed", `dev3 could not finish it (${String((error as Error)?.message ?? error).slice(0, 200)}).${sent ? ` ${SENT_NOTE}` : ""}`, sent);
		}
	}

	private at(): string {
		return new Date(this.deps.now?.() ?? Date.now()).toISOString();
	}

	/** The stored account, or the first usable one while none is. Never another in the stored one's place. */
	private async account(): Promise<HarnessImageGenAccount> {
		const setting = await this.deps.setting();
		if (setting?.enabled === false) throw new Refusal("off", OFF);
		const accounts = await this.deps.accounts();
		const account = setting?.accountId ? accounts.find((each) => each.id === setting.accountId) : accounts.find((each) => !each.unusable);
		if (!account || account.unusable) throw new Refusal("account", "the ChatGPT subscription for images is not usable any more. The user has to pick one in Settings; dev3 does not switch to another");
		return account;
	}

	/** The last look at the setting before a request leaves. The suggested account becomes the stored one here, so a later image cannot land on another. */
	private settle(accountId: string): Promise<void> {
		return this.deps.changeSetting((current) => {
			if (current?.enabled === false) throw new Refusal("off", OFF);
			if (current?.accountId && current.accountId !== accountId) throw new Refusal("account", "the user picked another ChatGPT subscription for images just now. Nothing was sent");
			return current?.accountId ? null : { enabled: true, accountId };
		});
	}

	/**
	 * What an identical request already did. The same call, or an image no turn ever got (dev3 died first), gives that image
	 * again. One whose fate is unknown is never sent again; one that failed or was stopped, not again in the same turn.
	 */
	private before(turn: HarnessImageGenTurn, key: string, fingerprint: string, journal: ImageGenRecord[]): HarnessImageGenReply | null {
		for (const entry of [...journal].reverse()) {
			if (entry.fingerprint !== fingerprint) continue;
			if (entry.state === "done") {
				const undelivered = !this.handed.has(entry.image.id) && !sessionHasImage(turn.dir, entry.image.id);
				if (entry.key === key || undelivered) return this.done(entry, true);
				continue;
			}
			if (entry.state === "sent" || entry.reason === "unknown") return { result: { state: "failed", reason: "duplicate", sent: false }, text: `No image: this exact request was already sent and dev3 has no answer to it. dev3 did not send it again. ${SENT_NOTE}` };
			if (entry.key === key || entry.runId === turn.runId) return { result: { state: "failed", reason: "duplicate", sent: false, ...(entry.limitId ? { limitId: entry.limitId } : {}), ...(entry.resetsAt ? { resetsAt: entry.resetsAt } : {}) }, text: "No image: this exact request already ran in this turn and gave none. dev3 did not send it again. Tell the user what happened." };
		}
		return null;
	}

	private done(entry: RecordBody<Extract<ImageGenRecord, { state: "done" }>>, replayed: boolean): HarnessImageGenReply {
		const { image, inputs, account, accountId, workspace, transparentBackground, generationId } = entry;
		const stored = this.readImage(image.id);
		this.handed.add(image.id);
		const size = image.width && image.height ? `, ${image.width}x${image.height}` : "";
		return {
			result: { state: "done", image, inputs, account, ...(accountId ? { accountId } : {}), ...(workspace ? { workspace } : {}), ...(transparentBackground !== undefined ? { transparentBackground } : {}), ...(generationId ? { generationId } : {}), ...(replayed ? { replayed: true as const } : {}) },
			text: stored
				? `Image ${image.id} (${image.mimeType}${size}). The user sees it in the chat. Original: ${stored.path}. Copy it into the project only if the user asks for it there.${replayed ? " It was already generated by an identical earlier request: nothing was sent again." : ""}`
				: `Image ${image.id} was generated, but its file is gone from dev3's media library. Nothing was sent again: tell the user.`,
			...(stored ? { image: { data: stored.bytes.toString("base64"), mimeType: stored.mimeType } } : {}),
		};
	}

	private why(answer: Refused, account: string): string {
		const said = answer.detail ? ` (${answer.detail})` : "";
		switch (answer.reason) {
			case "limit": return `the image limit of the ChatGPT subscription${account} is used up${answer.resetsAt ? ` until ${new Date(answer.resetsAt * 1000).toISOString()}` : ""}. dev3 does not switch to another account or an API key. Tell the user.`;
			case "signed-out": return `the service refused the ChatGPT sign-in${account}${said}. The user has to check that account.`;
			case "rejected": return `the service refused the request${said}. Tell the user what it said.`;
			case "cancelled": return `the call was stopped after the request had left. ${SENT_NOTE}`;
			case "unknown": return `the request left, and no answer came back${said}. ${SENT_NOTE}`;
			default: return `the service failed${said}. dev3 does not retry. ${SENT_NOTE}`;
		}
	}

	private async sources(turn: HarnessImageGenTurn, names: unknown, journal: ImageGenRecord[]): Promise<{ name: string; bytes: Buffer; mimeType: string }[]> {
		if (names === undefined) return [];
		if (!Array.isArray(names) || names.length < 1 || names.length > MAX_IMAGE_GEN_SOURCES || names.some((name) => typeof name !== "string" || !name)) {
			throw new Refusal("invalid", `name 1 to ${MAX_IMAGE_GEN_SOURCES} images, or leave \`images\` out to generate from text alone`);
		}
		const read = [];
		let total = 0;
		for (const name of names as string[]) {
			const bytes = await this.source(turn, name, journal);
			const mimeType = imageMimeOf(bytes);
			if (!isGeneratedImageType(mimeType)) throw new Refusal("invalid", `“${name}” is not a PNG, JPEG or WebP image`);
			total += bytes.length;
			if (total > MAX_SOURCES_BYTES) throw new Refusal("invalid", `the images are over ${MAX_SOURCES_BYTES / 1024 / 1024} MB together`);
			read.push({ name, bytes, mimeType });
		}
		return read;
	}

	private async source(turn: HarnessImageGenTurn, name: string, journal: ImageGenRecord[]): Promise<Buffer> {
		const attachment = /^attachment:(\d{1,2})$/.exec(name);
		if (attachment) {
			const image = turn.attachments[Number(attachment[1]) - 1];
			if (!image) throw new Refusal("invalid", `the user's current message has no ${name}`);
			return Buffer.from(image.data, "base64");
		}
		if (GENERATED_IMAGE_ID.test(name)) {
			// Another conversation's image is not this one's to send.
			const own = journal.some((entry) => entry.state === "done" && entry.image.id === name) && generatedImagePath(this.library, name);
			if (!own) throw new Refusal("invalid", `${name} was not generated in this conversation, or its file is gone`);
			return readFile(own);
		}
		const removed = removedChatImage(turn.dir, name);
		if (removed) throw new Refusal("invalid", removed);
		const file = await worktreeFile(turn.worktreePath, name).catch(() => null);
		if (!file) throw new Refusal("invalid", `“${name}” is not a file inside the worktree`);
		if (file.size > MAX_SOURCE_BYTES) throw new Refusal("invalid", `“${name}” is over ${MAX_SOURCE_BYTES / 1024 / 1024} MB`);
		return readFile(file.path);
	}
}
