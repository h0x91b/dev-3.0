Short: No large-dialog flash for unplayable video

Previewing a video whose codec the engine refuses no longer opens the file preview at full content size for a frame before it shrinks to the small notice. The preview now knows about the refused codec on its first render and shows the notice size at once.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2229)
