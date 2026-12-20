Short: Inline dev3 UI blocks in replies

An agent in dev3's own harness can now answer with dev3's own UI inline: a fenced `dev3` block of static HTML using the UI kit classes renders right in the reply as cards, stats, callouts, checklists, steps, key-value lists, pills and tables, in both themes. The HTML is limited to an allowlist of tags, attributes and classes (no scripts, styles, images or handlers), a placeholder holds the place while the block streams, and the agent learns the catalog from a short system-prompt note plus the `dev3-ui-blocks` skill.
