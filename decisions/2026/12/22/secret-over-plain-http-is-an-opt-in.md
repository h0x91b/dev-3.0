# Entering a secret over plain HTTP is a per-request opt-in

## Context
`dev3 secret run` disabled the dialog's input whenever the page was neither HTTPS nor loopback. On a headless server opened as `http://<private-ip>:<port>` that left no way to answer the request, and the disabled field looked like a live one, so it was reported as "the dialog cannot be typed into".

## Investigation
In Chrome at a non-loopback `http://` host the input is `disabled`; focus trap, keyboard guard and RPC all work once it is enabled. The rest of that session (access token, terminal input) already crosses the same unencrypted connection.

## Decision
`SecretRequestModal` keeps the field locked on such a page, says what the risk is, and offers a checkbox that unlocks it. The acceptance is bound to the request id, so every request asks again, and withdrawing it clears the field. `secretTransportAllowed()` is unchanged: HTTPS, loopback and the desktop app never see the checkbox. A disabled field is now dimmed.

## Risks
A user who accepts sends the value in clear text over the network path to dev3; anyone able to read that traffic gets it. The warning says so before the field unlocks.

## Alternatives considered
- Dropping the gate: silent clear-text secrets, and nobody would learn that HTTPS avoids it.
- Keeping the block with better wording: a private-network server without a certificate still cannot use the feature.
- Encrypting in the page: `crypto.subtle` is absent outside secure contexts, and whoever can alter the traffic can alter the page's script too.
- Remembering the choice per host: one tick would then cover secrets the user has not seen yet.
