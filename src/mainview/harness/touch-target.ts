/** Touch and narrow screens get a 44px target (bible §12), in px: the app scales rem down on a phone. */
export const TOUCH_TARGET = "max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
/** The same target for a round icon button: it grows both ways, so it stays a circle. */
export const ROUND_TOUCH_TARGET = "max-sm:size-[44px] [@media(pointer:coarse)]:size-[44px]";
