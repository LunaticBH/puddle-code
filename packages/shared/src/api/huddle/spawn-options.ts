/**
 * Model and effort on huddle and puddlang spawns (application 28.107, peer
 * agents X6). A node parameter with the `model` or `effort` editor chooses
 * what the agents it spawns launch with. Start and Apply check it against the
 * node's accounts as a start does, refusing with 400 `effort_unsupported` or
 * `launch_options_unsupported`, 409 `launch_options_unsupported`, or 400
 * `invalid_launch_options` for a value that is not a model or an effort. A
 * client checks this floor before offering the editors.
 */
export const HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE = { major: 28, minor: 107 } as const;
