const ROLE_BASE = "inline-flex min-h-9 items-center justify-center rounded-lg border px-3 py-1.5 text-sm transition-colors disabled:opacity-50 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";

/** Every action of the subagent role views, outside the kit too: Save is the main one, the rest rank second. */
export const ROLE_BUTTON = `secondary-lift ${ROLE_BASE} border-edge text-fg`;
export const ROLE_BUTTON_PRIMARY = `${ROLE_BASE} border-transparent bg-accent-fill font-semibold text-white hover:bg-accent-fill-hover`;
