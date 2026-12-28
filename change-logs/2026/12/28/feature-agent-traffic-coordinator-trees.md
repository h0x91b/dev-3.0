Short: Per-coordinator trees in agent traffic

Agent traffic's node graph now lays out multiple coordinators in a project as separate side-by-side trees instead of stacking them into one vertical column above a shared worker grid. Workers group under their parent coordinator by task lineage (with message volume as fallback), while cross-tree messages continue to route cleanly between trees.
