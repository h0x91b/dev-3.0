import { providerFamily } from "../../../../shared/harness-accounts";
import type { HarnessComposerAccount } from "../../../../shared/harness-conversation";
import type { TaskSubscriptions } from "../../../../shared/provider-subscriptions";
import { harnessAccountExcluded, harnessAccountOut, pickHarnessAutoAccount, previewHarnessAutoAccount } from "../../auto-account";
import { ChatSubscriptions, type ChatSubscriptionsDeps } from "../../chat-subscriptions";

/** One chat's accounts per provider, kept in `kept`, on the host's real rules and the launch's real Auto. */
export function memorySubscriptions(chatId: string, accounts: () => readonly HarnessComposerAccount[], kept: TaskSubscriptions = {}, over: Partial<ChatSubscriptionsDeps<{ harnessSubscriptions?: TaskSubscriptions | null }>> = {}) {
	const ids = { projectId: "p1", taskId: chatId };
	const store = new ChatSubscriptions({
		task: async () => ({ harnessSubscriptions: kept }),
		start: () => null,
		save: async (_ids, family, entry) => {
			kept[family] = entry;
			return { harnessSubscriptions: kept };
		},
		accounts: async () => accounts(),
		out: harnessAccountOut,
		excluded: harnessAccountExcluded,
		auto: (request, reserveAs) => (reserveAs === null ? previewHarnessAutoAccount(request) : pickHarnessAutoAccount({ ...request, reservationKey: reserveAs })),
		...over,
	});
	return {
		kept,
		take: (request: Parameters<typeof store.take>[1], reserveAs: string | null) => store.take(ids, request, reserveAs),
		bind: async (provider: string, { accountId, label, keeps }: { accountId: string; label: string; keeps?: true }) => store.bind(ids, provider, keeps ? kept[providerFamily(provider)] : { mode: "picked", accountId, label }),
	};
}
