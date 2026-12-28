export interface NavigationGuard {
	isDirty: () => boolean;
	onSave: () => Promise<void>;
	/** The user leaves without saving. */
	onDiscard: () => void;
}
