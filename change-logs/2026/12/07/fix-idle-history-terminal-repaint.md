Short: Idle scrolled-back terminal stops repainting

A native-terminal pane left scrolled up into its history no longer repaints every row on every animation frame while nothing changes; in a browser this cut an idle pane from about 45% of a CPU core to near zero. It repaints as before on new output, scrolling, selection, link hover and scrollbar fades.

Suggested by @Inilien (h0x91b/dev-3.0#2484)
