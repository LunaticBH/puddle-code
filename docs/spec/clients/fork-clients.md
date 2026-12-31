# Client additions (fork)

Fork additions to the [specification](../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## Desktop window ownership (implementation in progress)

Extends SPEC §10.

Application 28.91 (memory and history M10d) adds an optional one-shot chat reveal,
`reveal: {cursor}` with a cursor of 1 to 1,024 characters, to the project route request
and its `navigate-project` command, and the preload capability `windows.chatReveal`.
Main forwards the reveal unchanged in the `navigate-project` it sends to a project window
or to the host. A returned project restored into the calling window gets the route alone,
because that window keeps its own reveal. Older shells and renderers strip the field. The
reveal is never persisted: not in the window route, the window state, the reopen record,
an arrangement or a transfer record.

The renderer's project router (`windows/navigation/`) sends the reveal only when a push
names the session its reveal is for and the shell advertises `windows.chatReveal`. A
window that receives `navigate-project` with a reveal writes it into the new history
entry as the M10a router state, so its workspace reveals the message as for a local
push. A returned project restored into the calling window takes its reveal from a
restore slot: one module variable in that renderer, held while the route call runs,
replaced or cleared by the next routing intent and released when the call settles. The
destination transfer's staged navigation takes it only for the exact profile and route,
and the restored entry receives it after the transfer commits, because a staging
workspace keeps exactly its capture. When main answers that another window handles the
route, the shell lacks `windows.chatReveal`, and the reveal was neither taken here nor
superseded by a newer intent, the source says "The other window did not jump to the
message, because this desktop app cannot pass it on. Update the desktop app to jump."
in a toast. A failed route call keeps the router's existing error toast and adds no
reveal line.
