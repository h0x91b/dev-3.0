/**
 * Texts of the kinds an agent's context holds, with what two public tokenizers count for them: gpt-tokenizer 3.0.1
 * (o200k_base) and @anthropic-ai/tokenizer 0.0.4 (Anthropic's published Claude one, older than its current models).
 * The counts are recorded, not computed here: neither tokenizer is a dependency.
 */
export interface TokenSample {
	name: string;
	text: string;
	gpt: number;
	claude: number;
}

const lines = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => line(index)).join("\n");

const ENGLISH = `The queue starts a run once its workers fit into the budget, first come first served. A run that waits says who it is waiting for, so nobody mistakes the pause for a hang. When a process dies without releasing its share, the next one to look finds the stale entry, checks that its owner is gone, and takes the share back.

Two things are left open on purpose. The budget is a number of workers, not of cores, because a worker that waits on a disk costs almost nothing. And the order is not a priority: a short run behind a long one waits, which is easier to explain than a rule nobody can predict.`;

const RUSSIAN = `Очередь запускает прогон, как только его воркеры помещаются в бюджет: кто первый пришёл, тот первый и поехал. Ожидающий прогон пишет, кого именно он ждёт, чтобы никто не принял паузу за зависание. Если процесс умер и не вернул свою долю, следующий найдёт устаревшую запись, проверит, что владельца больше нет, и заберёт долю обратно.

Два решения оставлены открытыми намеренно. Бюджет считается в воркерах, а не в ядрах, потому что воркер, который ждёт диск, почти ничего не стоит. И порядок не является приоритетом: короткий прогон за длинным подождёт, зато это проще объяснить, чем правило, которое никто не может предсказать.`;

const CODE = `export async function takeShare(queue: QueueFile, wanted: number, now = Date.now()): Promise<Lease | null> {
	const entries = (await queue.read()).filter((entry) => isAlive(entry.pid) && now - entry.touchedAt < STALE_AFTER_MS);
	const used = entries.reduce((sum, entry) => sum + entry.workers, 0);
	if (used + wanted > MAX_WORKERS) {
		log.info("waiting for a share", { wanted, used, ahead: entries.map((entry) => entry.label) });
		return null;
	}
	const lease: Lease = { id: randomUUID(), pid: process.pid, workers: wanted, touchedAt: now };
	await queue.write([...entries, lease]);
	return lease;
}

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};`;

const JSON_TEXT = JSON.stringify(
	Array.from({ length: 12 }, (_, i) => ({ id: `task-${i}`, status: i % 2 ? "in-progress" : "review", priority: `P${i % 5}`, labels: ["harness", "bug"], updatedAt: `2026-12-${10 + i}T08:15:00Z`, seq: 3100 + i, parent: null })),
	null,
	2,
);

const LOG = lines(40, (i) => `2026-12-22T09:${String(i).padStart(2, "0")}:07.${100 + i}Z INFO worker-${i % 7} GET /api/v2/tasks/${(i * 7919 + 4096).toString(16)}?limit=50 200 ${(i * 37) % 97}ms`);

export const TOKEN_SAMPLES: TokenSample[] = [
	{ name: "English prose", text: ENGLISH, gpt: 131, claude: 133 },
	{ name: "Russian prose", text: RUSSIAN, gpt: 172, claude: 329 },
	{ name: "TypeScript", text: CODE, gpt: 211, claude: 254 },
	{ name: "JSON", text: JSON_TEXT, gpt: 944, claude: 927 },
	{ name: "a server log", text: LOG, gpt: 1540, claude: 1544 },
	{ name: "all of them, mixed", text: [ENGLISH, RUSSIAN, CODE, JSON_TEXT, LOG].join("\n\n"), gpt: 2998, claude: 3195 },
];
