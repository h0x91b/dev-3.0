/** Touch and narrow screens get a 44px target (bible §12), in px: the app scales rem down on a phone. */
export const TOUCH_TARGET = "max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
/**
 * A composer round button: 36px to the eye on touch, 44px to the finger through an invisible hit area,
 * so it never swells into a big circle with a tiny glyph. 5px from the padding box is 4px past the 1px border;
 * its row needs COMPOSER_ROW_GAP so hit areas never overlap.
 */
export const ROUND_HIT_TARGET =
	"relative after:absolute after:inset-0 after:content-[''] max-sm:!size-[36px] max-sm:after:-inset-[5px] [@media(pointer:coarse)]:!size-[36px] [@media(pointer:coarse)]:after:-inset-[5px]";
/** The same for a composer pill (the settings chip, Stop): 36px tall, 44px to the finger. */
export const PILL_HIT_TARGET =
	"relative after:absolute after:inset-0 after:content-[''] max-sm:!h-[36px] max-sm:after:-inset-y-[5px] [@media(pointer:coarse)]:!h-[36px] [@media(pointer:coarse)]:after:-inset-y-[5px]";
/** The glyph inside a ROUND_HIT_TARGET, in px for the same reason. */
export const HIT_ICON = "max-sm:!size-[18px] [@media(pointer:coarse)]:!size-[18px]";
/** 8px between composer controls on touch: two 4px hit-area extensions meet without overlapping. */
export const COMPOSER_ROW_GAP = "max-sm:gap-[8px] [@media(pointer:coarse)]:gap-[8px]";
