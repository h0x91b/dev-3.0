# Windows can explain a failed launch without a renderer

## Context

The Windows installer reaches machines without Evergreen. A created window does not prove WebView2 started, and a double-click has no console. The measured renderer budget stays at 180 seconds (`renderer-ready-budget-from-measured-distribution`).

## Decision

Setup checks the machine and user registrations against the browser executable's version resource. Only an explicit Yes downloads Microsoft's Evergreen bootstrapper; a valid Microsoft Authenticode signature is required before execution. If still missing, show standalone/offline instructions and leave the shortcut available without starting a broken window.

The desktop asks the packaged WebView2Loader for the available version before starting services. Only its documented `HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)` proves absence. Other results still need `dom-ready`; a timeout is not proof of a broken installation.

The sole native-dialog exception is a failed Windows desktop launch without a renderer. `WTSSendMessageW` targets only the current active session with an input desktop, never headless, SSH or CI. Windows owns the message, so exit 8 does not depend on a click. The diagnostic goes to the daily log and stderr even if the system message fails.

## Risks

A version resource cannot prove every dependency is intact. Controller failures with no signal still wait for the watchdog. A runner can point the loader at an empty folder and observe failure, but cannot prove a person saw the message.

## Alternatives considered

React, a splash in the webview and browser dialogs all need the missing renderer. A toast can be suppressed, and a blocking message box can keep a failed launch alive. Warning on elapsed time alone risks alarming a healthy user.
