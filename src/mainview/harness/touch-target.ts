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
/**
 * The tray's remove dot on touch, in px (rem shrinks on a phone): a 20px dot 4px past its card's corner, reaching
 * 44px through ::after, which starts 1px inside the border. Its reach past the card stays under TRAY_GAP_TOUCH both
 * ways (11 of 12 up, 5 of 6 sideways), so it never covers a neighbour (review 2707 B1, W1'); the rest lies over its own card.
 */
export const TRAY_REMOVE_TOUCH =
	"max-sm:!size-[20px] max-sm:-top-[4px] max-sm:-end-[4px] max-sm:after:-top-[8px] max-sm:after:-bottom-[18px] max-sm:after:-start-[24px] max-sm:after:-end-[2px] " +
	"[@media(pointer:coarse)]:!size-[20px] [@media(pointer:coarse)]:-top-[4px] [@media(pointer:coarse)]:-end-[4px] [@media(pointer:coarse)]:after:-top-[8px] [@media(pointer:coarse)]:after:-bottom-[18px] [@media(pointer:coarse)]:after:-start-[24px] [@media(pointer:coarse)]:after:-end-[2px]";
export const TRAY_REMOVE_ICON_TOUCH = "max-sm:!size-[12px] [@media(pointer:coarse)]:!size-[12px]";
export const TRAY_GAP_TOUCH = "max-sm:gap-x-[6px] max-sm:gap-y-[12px] [@media(pointer:coarse)]:gap-x-[6px] [@media(pointer:coarse)]:gap-y-[12px]";
/** The 44px target inside a kit popover, whose `.popover button` rule outranks a plain utility. */
export const POPOVER_TOUCH_TARGET = "max-sm:!min-h-[44px] [@media(pointer:coarse)]:!min-h-[44px]";
