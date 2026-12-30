Short: Per-coordinator trees in agent traffic

Agent traffic's node graph now lays out multiple coordinators in a project as separate side-by-side trees instead of stacking them into one vertical column above a shared worker grid, with a Coordinator trees toggle on the canvas to switch back to the stacked layout. Workers group under their parent coordinator by task lineage (or the first coordinator that wrote to them), while cross-tree messages continue to route cleanly between trees.

Contributed by @nadavsheinbein (#3258)
