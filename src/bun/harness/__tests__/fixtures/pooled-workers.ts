/** One account's workers from the pool dev3 itself uses, for a host that has no `runner.ts` of its own. */
import type { HarnessAccountWorker } from "../../account-worker";
import type { HarnessAccount } from "../../runner";
import { HarnessWorkerPool } from "../../worker-pool";

export function pooledWorkers(spawn: (pool: HarnessWorkerPool) => HarnessAccountWorker, max?: number) {
	const pool = new HarnessWorkerPool(max);
	const spawned: HarnessAccountWorker[] = [];
	const place = ({ chat }: Pick<HarnessAccount, "chat">) => pool.place({ accountId: "contract", extensionSet: "", config: "" }, chat, () => {
		const worker = spawn(pool);
		spawned.push(worker);
		return worker;
	});
	return { pool, spawned, place };
}
