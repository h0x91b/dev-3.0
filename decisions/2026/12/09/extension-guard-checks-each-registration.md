# The extension guard checks each registration, not every slot

## Context
The guard that unloads an extension registering an item its manifest does not declare subscribed to every slot and,
on any change, rescanned every item of every slot. It also found an item's owner by walking all extension fibers. Loading
N extensions therefore cost ~N² item reads (70 300 for 100 extensions in `extension-load-budget.test.ts`).

## Decision
`SlotRegistry.onRegistered` (`plugins/slot-registry.ts`) tells the guard about the one entry just registered, and
`enforceDeclared` (`plugins/runtime.ts`) checks only that entry; owners come from the `fiberOwners` index. An item
registered while an extension starts cannot be attributed yet (its context points at the fiber `plugin()` resolves to),
so it is queued and checked right after `await fiber`. The listener fires only after `ctx.effect` has returned: firing
inside the effect meant a guard that disposed the owner could not remove the entry, so an undeclared item registered
after load stayed in its slot (a bug the old rescan had too).

## Risks
A registration path that bypasses `register()` would go unchecked; there is none today. The queue relies on loads being
serialized (`syncChain`).

## Alternatives considered
Rescanning only the changed slot keeps N² inside one busy slot (all board views share one). Diffing `list()` against a
set of checked entries is still a full read per change.
