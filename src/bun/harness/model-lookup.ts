import type { HarnessModelRef } from "../../shared/harness-conversation";

/**
 * The account's models by name. pi composes a provider's whole list anew for every lookup, which makes one pass over
 * all models quadratic: inside `forAll` every lookup is answered from one list.
 */
export function modelLookup<M extends HarnessModelRef>(runtime: { getModel(provider: string, id: string): M | undefined; getModels(): readonly M[] }) {
	let listed: Map<string, M> | null = null;
	return {
		get: (provider: string, id: string): M | undefined => (listed ? listed.get(`${provider}/${id}`) : runtime.getModel(provider, id)),
		forAll<T>(work: (models: readonly M[]) => T): T {
			const models = runtime.getModels();
			listed = new Map(models.map((model) => [`${model.provider}/${model.id}`, model]));
			try {
				return work(models);
			} finally {
				listed = null;
			}
		},
	};
}
