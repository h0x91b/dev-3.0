/**
 * "An agent's turn just ended", for whoever waited for it. The card is no signal for that: a turn that ends with a
 * question still open, or on a card that already stands where the end puts it, saves no board.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onAgentTurnEnded(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function noteAgentTurnEnded(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch {
			// A listener's failure must never reach the turn that just ended.
		}
	}
}
