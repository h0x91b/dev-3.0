let current: string | null = null;

/** This page's id on the host while it beats: the restart gate names the page that agreed to lose its drafts by it. */
export function heartbeatClientId(): string | null {
	return current;
}

export function setHeartbeatClientId(id: string | null): void {
	current = id;
}
