#!/bin/bash
# Build the macOS native shims in src/native/macos/ into dist/native/*.dylib:
#   • dev3-notifications — UNUserNotificationCenter posting + click delegate
#     (decisions/2026/07/05/native-notification-click-shim.md);
#   • dev3-window-menu   — registers the Window menu as NSApp.windowsMenu
#     (decisions/2026/10/06/register-native-windows-menu.md);
#   • dev3-mouse-nav     — swipe events (Logi-style mouse Back/Forward) → route history
#     (decisions/2026/10/15/mouse-back-forward-swipe-shim.md);
#   • dev3-drag-paths    — file paths on the drag pasteboard, for oversized drops
#     (decisions/2026/11/28/oversized-drop-path-from-drag-pasteboard.md);
#   • dev3-session-end   — lets a logout, restart or shutdown go through
#     (decisions/2026/12/27/quit-asks-while-agents-work.md).
#
# On Linux (and on macOS without clang) this produces an empty dist/native/ so
# the electrobun.config.ts copy rule always has a source; each shim's loader
# degrades gracefully when its dylib is absent.
#
# Signing mirrors scripts/sign-cli-binaries.sh: ad-hoc by default (enough for
# AMFI on dev machines), Developer ID when ELECTROBUN_DEVELOPER_ID is set.

set -euo pipefail

OUT_DIR="dist/native"
mkdir -p "$OUT_DIR"

if [ "$(uname)" != "Darwin" ]; then
  exit 0
fi

if ! command -v clang >/dev/null 2>&1; then
  echo "[build-native-macos] clang not found — skipping (no click callback, no native Window menu items, no swipe back/forward, no original path for oversized drops, a logout stops at dev3)"
  exit 0
fi

build_shim() {
  local name="$1" frameworks="$2"
  local src="src/native/macos/${name}.m"
  local out="${OUT_DIR}/${name}.dylib"

  # Universal binary: release artifacts ship both arm64 and x64 macOS builds.
  # shellcheck disable=SC2086
  clang -dynamiclib -fobjc-arc -O2 \
    -mmacosx-version-min=11.0 \
    -arch arm64 -arch x86_64 \
    $frameworks \
    -o "$out" "$src"

  if command -v codesign >/dev/null 2>&1; then
    codesign --remove-signature "$out" 2>/dev/null || true
    if [ -n "${ELECTROBUN_DEVELOPER_ID:-}" ]; then
      codesign --force --verbose --timestamp \
        --sign "$ELECTROBUN_DEVELOPER_ID" \
        --options runtime \
        "$out"
      echo "[build-native-macos] Developer ID signed: $out"
    else
      codesign --force --sign - "$out"
      echo "[build-native-macos] ad-hoc signed: $out"
    fi
  fi

  echo "[build-native-macos] built: $out"
}

build_shim dev3-notifications "-framework Foundation -framework UserNotifications"
build_shim dev3-window-menu "-framework AppKit"
build_shim dev3-mouse-nav "-framework AppKit"
build_shim dev3-drag-paths "-framework AppKit"
build_shim dev3-session-end "-framework AppKit"
