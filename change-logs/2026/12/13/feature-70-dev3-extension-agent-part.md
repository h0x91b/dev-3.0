Short: Extensions can carry an agent part

A dev3 extension can now name an `agent.js` part (extension API 1.4.0): a pi extension for dev3 task turns that installs from the same folder, is pinned by its own hash, and gets a consent dialog that spells out it runs with no sandbox, can read account credentials and run commands without asking. This release installs and pins agent parts; loading them into turns follows next.
