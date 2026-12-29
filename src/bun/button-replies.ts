import { BUTTON_REPLY_WINDOW_MS, MAX_BUTTON_REPLIES, SAME_PRESS_MS } from "../shared/extension-reply";
import { getExtensionsOverview } from "./extensions";

interface Pressed {
	at: number;
	text: string;
	sent: Promise<unknown>;
}

const MAX_REMEMBERED_CHATS = 200;

/** What extensions' buttons sent lately, per chat and extension: a double press sends once, and a flood is refused. */
export class ButtonReplies {
	private readonly recent = new Map<string, Pressed[]>();

	/** Runs `send` once per press. False: this extension already sent its share. A send that failed counts for nothing. */
	async press(chat: string, extensionId: string, text: string, send: () => Promise<unknown>, now = Date.now()): Promise<boolean> {
		const key = `${extensionId} ${chat}`;
		const pressed = (this.recent.get(key) ?? []).filter(({ at }) => now - at < BUTTON_REPLY_WINDOW_MS);
		this.recent.delete(key);
		this.recent.set(key, pressed);
		if (this.recent.size > MAX_REMEMBERED_CHATS) this.recent.delete(this.recent.keys().next().value as string);
		const same = pressed.find((each) => each.text === text && now - each.at < SAME_PRESS_MS);
		if (same) {
			await same.sent;
			return true;
		}
		if (pressed.length >= MAX_BUTTON_REPLIES) return false;
		const sent = send();
		const mine = { at: now, text, sent };
		pressed.push(mine);
		try {
			await sent;
			return true;
		} catch (error) {
			pressed.splice(pressed.indexOf(mine), 1);
			throw error;
		}
	}
}

/** The running extension that declared conversation item `itemId`: the host's own record names it, never the page. */
export async function answeringExtension(itemId: unknown): Promise<{ id: string; name: string } | null> {
	const [id, local] = typeof itemId === "string" ? itemId.split(":") : [];
	if (!id || !local) return null;
	const { enabled, extensions } = await getExtensionsOverview();
	const manifest = enabled ? extensions.find((each) => each.id === id && each.status === "active")?.manifest : null;
	const { harnessMarkdownBlocks = [], harnessToolRenderers = [], harnessPanels = [] } = manifest?.contributes ?? {};
	const declared = [...harnessMarkdownBlocks, ...harnessToolRenderers, ...harnessPanels].some((item) => item.id === local);
	return manifest && declared ? { id, name: manifest.name } : null;
}
