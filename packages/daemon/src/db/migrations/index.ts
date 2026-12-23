import { migration052 } from './052-session-history.js';
import { migration053 } from './053-runtime-limits.js';
import { migration054 } from './054-auto-continue.js';
import { migration055 } from './055-session-launch-options.js';
import { migration056 } from './056-project-kind.js';
import { migration057 } from './057-continue-pending.js';
import { migration058 } from './058-auto-continue-redecisions.js';
import { migration059 } from './059-session-unattended.js';
import { migration060 } from './060-huddle-completed-stop.js';
import { migration061 } from './061-peer-links.js';
import { migration062 } from './062-peer-settings.js';
import { migration063 } from './063-runtime-launch-origins.js';
import { migration064 } from './064-peer-turns.js';
import { migration065 } from './065-peer-cancel-requests.js';
import { migration066 } from './066-peer-turn-reasons.js';
import { migration067 } from './067-peer-moves.js';
import { migration051 } from './051-huddle-recoveries.js';
import { migration050 } from './050-huddle-session-operations.js';
import { migration001 } from './001-initial.js';
import { migration002 } from './002-project-hex-ids.js';
import { migration003 } from './003-profile-keyed-ui-state.js';
import { migration004 } from './004-profile-hex-ids.js';
import { migration005 } from './005-account-rate-limit-tracking.js';
import { migration006 } from './006-session-separate-branch.js';
import { migration007 } from './007-drop-rate-limit-tracking.js';
import { migration008 } from './008-default-branch-prefix.js';
import { migration009 } from './009-terminal-sessions.js';
import { migration010 } from './010-agent-title.js';
import { migration011 } from './011-project-archived.js';
import { migration012 } from './012-osc-title.js';
import { migration013 } from './013-profile-scoped-ui-state.js';
import { migration014 } from './014-scratchpad.js';
import { migration015 } from './015-profile-icon.js';
import { migration016 } from './016-session-env.js';
import { migration017 } from './017-session-cwd.js';
import { migration018 } from './018-project-abbrev.js';
import { migration019 } from './019-layouts.js';
import { migration020 } from './020-unique-agent-session-refs.js';
import { migration021 } from './021-agent-conversations.js';
import { migration022 } from './022-compilation-settings.js';
import { migration023 } from './023-follow-clone-base-branch.js';
import { migration024 } from './024-puddlang.js';
import { migration025 } from './025-agent-mode.js';
import { migration026 } from './026-headless-mode.js';
import { migration027 } from './027-compilation-defaults.js';
import { migration028 } from './028-project-colour.js';
import { migration029 } from './029-runtime-bindings.js';
import { migration030 } from './030-runtime-segments.js';
import { migration031 } from './031-runtime-observations.js';
import { migration032 } from './032-runtime-segment-terminals.js';
import { migration033 } from './033-runtime-stop-requests.js';
import { migration034 } from './034-runtime-code-runs.js';
import { migration035 } from './035-puddlang-runtime-turns.js';
import { migration036 } from './036-puddlang-runtime-spawns.js';
import { migration037 } from './037-runtime-turn-retention.js';
import { migration038 } from './038-runtime-attention.js';
import { migration039 } from './039-runtime-service-cleanup.js';
import { migration040 } from './040-programme-outcome-dispositions.js';
import { migration041 } from './041-runtime-result-capacity.js';
import { migration042 } from './042-window-arrangements.js';
import { migration043 } from './043-huddle-placements.js';
import { migration044 } from './044-huddle-stop-requests.js';
import { migration045 } from './045-huddle-runtime-turns.js';
import { migration046 } from './046-huddle-turn-cancellation.js';
import { migration047 } from './047-huddle-session-feed.js';
import { migration048 } from './048-huddle-runtime-spawns.js';
import { migration049 } from './049-huddle-spawn-outcomes.js';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Ordered, append-only. Schema changes always add a new entry (CLAUDE.md rule). */
export const MIGRATIONS: Migration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
  migration023,
  migration024,
  migration025,
  migration026,
  migration027,
  migration028,
  migration029,
  migration030,
  migration031,
  migration032,
  migration033,
  migration034,
  migration035,
  migration036,
  migration037,
  migration038,
  migration039,
  migration040,
  migration041,
  migration042,
  migration043,
  migration044,
  migration045,
  migration046,
  migration047,
  migration048,
  migration049,
  migration050,
  migration051,
  migration052,
  migration053,
  migration054,
  migration055,
  migration056,
  migration057,
  migration058,
  migration059,
  migration060,
  migration061,
  migration062,
  migration063,
  migration064,
  migration065,
  migration066,
  migration067,
];

/** Highest application database migration understood by this daemon build. */
export const DATABASE_SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;
