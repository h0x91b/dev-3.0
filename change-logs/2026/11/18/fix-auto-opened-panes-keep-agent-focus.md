Short: Background panes keep agent focus

Terminal panes that open without a user action (column and review agents, the Operations shell, git operation and setup re-run panes, `dev3 pane run`, `dev3 agent spawn`, `dev3 dev-server start`) no longer take keyboard focus from the agent pane. Panes you open yourself from the UI or with the ⌃B split keys still take focus, and on the native backend starting a dev server from the UI now moves focus to the server pane.

Contributed by @diverru (h0x91b/dev-3.0#2333)
