/**
 * The mapping table from application minors to fork features
 * (docs/roadmap/fork-protocol-counter.md D2 and 5.2). Fork n is what application 28.n meant
 * for n from 47 to 120, so floors and records keep their numbers and change only their axis.
 * Fork 1 to 46 are never used. `phrase` is part of the feature's comment line in
 * `protocol.ts`, so a number that changed its meaning is caught. Fork 121, the introduction of
 * the counter, replaces no application minor.
 */
export interface ForkFloor {
  readonly fork: number;
  /** The application minor this fork number replaces, or null for a fork-only number. */
  readonly application: { readonly major: 28; readonly minor: number } | null;
  readonly phrase: string;
}

const identity = (fork: number, phrase: string): ForkFloor => ({
  fork,
  application: { major: 28, minor: fork },
  phrase,
});

export const FORK_FLOORS: readonly ForkFloor[] = [
  identity(47, 'transcriptRetentionDays'),
  identity(48, 'sharedAgentConfig'),
  identity(49, 'shared config apply, adopt and reset'),
  identity(50, 'shared config item digests'),
  identity(51, 'limit_reached_at'),
  identity(52, 'migration preflight route'),
  identity(53, 'autoContinue'),
  identity(54, 'profile parity route'),
  identity(55, 'session transcript route'),
  identity(56, 'optional terminal tab view'),
  identity(57, 'WS transcript subscriptions'),
  identity(58, 'cut flags'),
  identity(59, 'a subagent'),
  identity(60, 'pending_prompt'),
  identity(61, 'prompt answer route'),
  identity(62, 'attachments into uploads/'),
  identity(63, 'session model and effort'),
  identity(64, 'agent settings route'),
  identity(65, 'chat project creation'),
  identity(66, 'account usage answers from the last reading'),
  identity(67, 'private host-control Shut down'),
  identity(68, 'first prompt too long'),
  identity(69, '`unsafe_repository`'),
  identity(70, 'optional `platform`'),
  identity(71, '`source_stranded`'),
  identity(72, 'proven host control on Windows'),
  identity(73, 'view=list'),
  identity(74, 'Shut down on a native Windows host'),
  identity(75, '`supervisor_left`'),
  identity(76, "sends the profile's continue message"),
  identity(77, '`account_switching`'),
  identity(78, '`resumed` marker'),
  identity(79, 'also continues a running turn'),
  identity(80, '`folder_trust`'),
  identity(81, '`limit_model`'),
  identity(82, '`agent_usage` counts only'),
  identity(83, 'the login watch'),
  identity(84, '`account_import`'),
  identity(85, '`single_account`'),
  identity(86, '`skip_downgrade_check`'),
  identity(87, 'Claude app export imports'),
  identity(88, 'reads of the Claude app archive'),
  identity(89, 'past-chat search'),
  identity(90, 'past-chat links'),
  identity(91, '`reveal`'),
  identity(92, '`historySkill`'),
  identity(93, 'local agent history routes'),
  identity(94, 'history skill report'),
  identity(95, 'continue preflight'),
  identity(96, 'continue operation'),
  identity(97, 'project memory'),
  identity(98, 'artifact chats'),
  identity(99, '`huddle_folder_trust_required`'),
  identity(100, 'huddle parameter editor `permissions`'),
  identity(101, '`stop-completed`'),
  identity(102, '`quietPaging: 1`'),
  identity(103, 'latest run read'),
  identity(104, '`effort_unsupported`'),
  identity(105, 'owner settings of peer agents'),
  identity(106, 'local agent peer routes'),
  identity(107, '`model` and `effort` on puddlang spawn options'),
  identity(108, 'start, `POST /agent-peer/chats`'),
  identity(109, 'asks, `POST /agent-peer/chats/:id/asks`'),
  identity(110, '`PUT /agent-peer/chats/:id/settings`'),
  identity(111, '`POST /agent-peer/relays`'),
  identity(112, 'nullable `reason` on a peer ask record'),
  identity(113, 'the efforts `ultra` and `persistent`'),
  identity(114, '`peer_prompt_unsent`'),
  identity(115, '`permission_needed`'),
  identity(116, '/peer/hand-back'),
  identity(117, '`POST /agent-peer/move`'),
  identity(118, '/peer/move/:move_id/note'),
  identity(119, 'transcript entry kind `recap`'),
  identity(120, '`fork_columns=1`'),
  { fork: 121, application: null, phrase: '`protocol.fork`' },
];
