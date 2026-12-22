// The dev3 UI kit's overlays and popover menus, shared by the artifact starter and the app.
// Framework-free and without import-time side effects: scripts/build-artifact-shell.ts inlines
// this file into the starter's app.js, and the app wraps it in React (src/mainview/ui-kit).
export function createOverlayKit(win) {
  const doc = win.document;
  // A card with overflow clips anything absolutely positioned inside it, and a
  // z-index cannot win. Every panel that opens over the page is promoted into the
  // browser top layer instead, where no ancestor overflow or stacking context
  // reaches it, and the kit places it against its trigger by hand.
  const topLayerSupported = typeof win.HTMLElement.prototype.showPopover === "function";
  const openOverlays = new Map();
  const VIEWPORT_MARGIN = 8;

  function placeOverlay(panel, anchor, options = {}) {
    const gap = options.gap ?? 5;
    const box = anchor.getBoundingClientRect();
    // `edge` places the panel above or below a larger box (a whole card) while it still lines up with the anchor.
    const edge = options.edge ? options.edge.getBoundingClientRect() : box;
    panel.style.position = "fixed";
    if (options.matchWidth) panel.style.width = `${Math.round(box.width)}px`;
    const scrolled = panel.scrollTop;
    panel.style.maxHeight = "";
    const natural = panel.getBoundingClientRect().height;
    const roomBelow = win.innerHeight - edge.bottom - gap - VIEWPORT_MARGIN;
    const roomAbove = edge.top - gap - VIEWPORT_MARGIN;
    const flip = natural > roomBelow && roomAbove > roomBelow;
    const height = Math.min(natural, Math.max(flip ? roomAbove : roomBelow, 96));
    panel.style.maxHeight = `${Math.round(height)}px`;
    // Measured at full height, a scrolled panel had nothing to scroll and lost its place.
    panel.scrollTop = scrolled;
    panel.style.top = `${Math.round(flip ? edge.top - gap - height : edge.bottom + gap)}px`;
    const width = panel.getBoundingClientRect().width;
    const start = options.align === "end" ? box.right - width : box.left;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(start, win.innerWidth - VIEWPORT_MARGIN - width));
    panel.style.left = `${Math.round(left)}px`;
    panel.dataset.placement = flip ? "top" : "bottom";
  }

  let overlayFrame;
  function repositionOverlays() {
    overlayFrame = undefined;
    openOverlays.forEach((entry, panel) => placeOverlay(panel, entry.anchor, entry.options));
  }
  function scheduleReposition() {
    if (!openOverlays.size || overlayFrame) return;
    overlayFrame = win.requestAnimationFrame(repositionOverlays);
  }
  // A panel's own scrolling moves no anchor.
  win.addEventListener("scroll", (event) => {
    if ([...openOverlays.values()].some(({ anchor }) => event.target === win || event.target.contains(anchor))) scheduleReposition();
  }, { capture: true, passive: true });
  win.addEventListener("resize", scheduleReposition);

  function openOverlay(panel, anchor, options = {}) {
    panel.dataset.open = "true";
    if (topLayerSupported) {
      if (!panel.hasAttribute("popover")) panel.setAttribute("popover", "manual");
      if (!panel.matches(":popover-open")) panel.showPopover();
    }
    openOverlays.set(panel, { anchor, options });
    placeOverlay(panel, anchor, options);
  }

  function closeOverlay(panel) {
    openOverlays.delete(panel);
    delete panel.dataset.open;
    if (topLayerSupported && panel.matches(":popover-open")) panel.hidePopover();
  }

  // ---- popover menus --------------------------------------------------------
  const popoverTriggers = new Map();

  function popoverItems(panel) {
    return [...panel.querySelectorAll('button, a[href], input, select, [tabindex]')]
      .filter((item) => !item.disabled && item.getAttribute("tabindex") !== "-1" && item.offsetParent !== null);
  }

  function closePopover(panel, restoreFocus = true) {
    const trigger = popoverTriggers.get(panel);
    if (!panel.dataset.open) return;
    const hadFocus = panel.contains(doc.activeElement);
    closeOverlay(panel);
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus && hadFocus) trigger?.focus();
  }

  function closeAllPopovers(except) {
    popoverTriggers.forEach((_, panel) => { if (panel !== except) closePopover(panel, false); });
  }

  function openPopover(panel) {
    const trigger = popoverTriggers.get(panel);
    if (!trigger) return;
    closeAllPopovers(panel);
    openOverlay(panel, trigger, popoverPlacement(trigger));
    trigger.setAttribute("aria-expanded", "true");
    (popoverItems(panel)[0] || panel).focus({ preventScroll: true });
  }

  // data-popover-edge="<selector>" opens clear of the closest such box; data-popover-align="end" lines up right edges.
  function popoverPlacement(trigger) {
    const selector = trigger.getAttribute("data-popover-edge");
    let edge = null;
    try { edge = selector ? trigger.closest(selector) : null; } catch {}
    return { gap: edge ? 8 : 6, ...(edge ? { edge } : {}), ...(trigger.getAttribute("data-popover-align") === "end" ? { align: "end" } : {}) };
  }

  function togglePopover(panel) {
    if (panel.dataset.open) closePopover(panel);
    else openPopover(panel);
  }

  function attachPanel(panel, trigger) {
    panel.classList.add("popover");
    if (!panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
    popoverTriggers.set(panel, trigger);
  }

  // A menu closes on the action it was opened for; opt out per item when the
  // panel is a filter panel rather than a menu.
  function closeOnItem(panel, signal) {
    panel.addEventListener("click", (event) => {
      const item = event.target.closest("button, a[href]");
      if (item && panel.contains(item) && !item.hasAttribute("data-popover-keep-open")) closePopover(panel);
    }, { signal });
  }

  // Focus that leaves both the panel and its trigger closes the menu, as Tab out of a select does.
  function closeOnFocusLeave(panel, trigger, signal) {
    const leave = (event) => {
      const to = event.relatedTarget;
      const current = popoverTriggers.get(panel);
      if (!panel.dataset.open || !to || panel.contains(to) || current?.contains(to)) return;
      closePopover(panel, false);
    };
    panel.addEventListener("focusout", leave, { signal });
    trigger.addEventListener("focusout", leave, { signal });
  }

  /** Wires a trigger to its panel: ARIA state, click to toggle, arrow keys inside. Abort `signal` to unwire. */
  function bindPopover(trigger, panel, signal) {
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", "false");
    attachPanel(panel, trigger);
    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePopover(panel);
    }, { signal });
    closeOnItem(panel, signal);
    closeOnFocusLeave(panel, trigger, signal);
    panel.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = popoverItems(panel);
      if (!items.length) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const index = items.indexOf(doc.activeElement);
      items[(index + step + items.length) % items.length].focus();
    }, { signal });
    signal?.addEventListener("abort", () => {
      closePopover(panel, false);
      if (popoverTriggers.get(panel) === trigger) popoverTriggers.delete(panel);
    });
  }

  function initializePopovers(root) {
    root.querySelectorAll("[data-popover-trigger]:not([data-popover-ready])").forEach((trigger) => {
      const panel = doc.getElementById(trigger.getAttribute("data-popover-trigger"));
      if (!panel) return;
      trigger.dataset.popoverReady = "true";
      bindPopover(trigger, panel);
    });
  }

  // Code that builds a panel after load registers it the same way the markup
  // does, so a dynamic menu gets the same top layer and dismissal.
  function popoverHandle(panel, anchor) {
    if (!panel) return { open() {}, close() {}, toggle() {}, get isOpen() { return false; } };
    if (anchor) {
      attachPanel(panel, anchor);
      if (!panel.dataset.popoverReady) {
        panel.dataset.popoverReady = "true";
        closeOnItem(panel);
        closeOnFocusLeave(panel, anchor);
      }
    }
    return {
      open: () => openPopover(panel),
      close: () => closePopover(panel),
      toggle: () => togglePopover(panel),
      get isOpen() { return Boolean(panel.dataset.open); },
    };
  }

  doc.addEventListener("pointerdown", (event) => {
    popoverTriggers.forEach((trigger, panel) => {
      if (!panel.dataset.open) return;
      if (panel.contains(event.target) || trigger.contains(event.target)) return;
      closePopover(panel, false);
    });
  }, true);
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    popoverTriggers.forEach((_, panel) => { if (panel.dataset.open) closePopover(panel); });
  });

  return { openOverlay, closeOverlay, scheduleReposition, closeAllPopovers, bindPopover, initializePopovers, popoverHandle };
}
