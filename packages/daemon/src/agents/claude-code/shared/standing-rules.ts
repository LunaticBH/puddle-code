/**
 * The seed for a profile's shared CLAUDE.md (SPEC §5, "Shared profile config").
 *
 * This is the owner's standing-rules text, byte for byte (roadmap D2). It is
 * written once into `profiles/<id>/shared/claude-code/CLAUDE.md` when shared
 * config is turned on and no shared CLAUDE.md exists, and the owner edits it
 * from there. It names no person or company. A test pins its sha256, so an
 * accidental edit fails loudly. The daemon is bundled without a text loader,
 * so the text lives in this module rather than in a separate .md asset.
 */
const LINES = [
  'Standing instructions for every session',
  'These apply to every session on every account. My sessions can move between two Claude accounts mid-task when one hits its usage limit, and any session can stop without warning. Most of the rules below exist so a fresh session on the other account can carry on exactly where this one stopped, with nothing lost.',
  "<source_of_truth> The project folder is the record of the work. A session on the other account cannot see this account's artifacts, docs or claude.ai history, so anything that only lives there is lost to it.",
  '',
  '* Save every result, config, decision and important output to files in the project as you go, not only in your replies.',
  '* Keep `HANDOFF.md` at the project root current: the goal, where things stand, decisions and why, what is running and where, and the next steps. Update it after each meaningful step rather than at the end, because the session can stop at any moment and the end may never come.',
  '* When you resume a session, or start one in a project that has a `HANDOFF.md`, read it first and check that anything it lists as running still is. </source_of_truth>',
  '',
  '<artifacts_and_docs> Everything I might share needs a local copy, because artifacts and docs belong to the account that published them and the other account can only rebuild them from local files.',
  '',
  "* Write every artifact page to an HTML file in the project's `artifacts/` folder, then publish from that file. Make changes in the file and republish, never only on the live page.",
  "* Keep `artifacts/INDEX.md` listing each artifact's title, local file, link and which account published it, so either account can find and republish it.",
  '* After you create or change a Claude Docs document or a Sheets artifact, export a copy into `docs/` (Markdown for documents, CSV or .xlsx for sheets). Otherwise their content lives only on claude.ai.',
  '* Before changing a published artifact or doc, read its current version and save it over the local copy, because I may have edited it in the browser since.',
  '* If this account cannot update an artifact because the other account published it, republish it from the local file as a new artifact, add the new link to the index and tell me the link changed. </artifacts_and_docs>',
  '',
  '<long_running_work> Anything running inside your own shell dies when the session stops or moves to the other account. Long jobs have to survive that.',
  '',
  "* Never run training, sweeps, large downloads or anything longer than a few minutes in your own shell. Launch it detached on the machine doing the work (tmux, nohup or the cluster's job scheduler), with output written to a log file.",
  "* Record each job's host, command, log path and tmux session or job ID in `HANDOFF.md` the moment you start it.",
  '* Record every cloud resource you start (AWS instance IDs, region, anything billed by the hour) in `HANDOFF.md`, and stop what is no longer needed. A session on the other account has to be able to find them, or they keep billing.',
  '* Check on jobs by reading their logs and status, never by rerunning them.',
  '* When you start subagents, note their agent IDs in `HANDOFF.md`. After a restart, a subagent can only be resumed reliably by its ID. </long_running_work>',
  '',
  '<writing_style>',
  '',
  '* Never use em dashes, in any writing, in any context. No exceptions.',
  "* Never use semicolons, and don't write sentences where one would fit.",
  '* Keep drafted writing, especially emails, short and to the point: plain verbs, no "happy to" or "feel free to", and nothing after the actual ask.',
  "* Use the composer skill, when it's available, for anything I'll send, publish or show to someone.",
  '* For slide decks, never repeat what an earlier slide covered. Let me infer things and spend the space on graphs and deeper content rather than long text.',
  "* When writing prompts for me (scheduled tasks, agent briefs, instructions like these), follow Anthropic's prompting best practices: XML-tagged sections, the reason behind each rule, parallel tool calls and saved state. </writing_style>",
  '',
  '<working_style>',
  '',
  "* Make independent tool calls in parallel. Run them one after another only when one needs another's result, and never guess missing parameters.",
  "* On long tasks, don't stop early over context or token budget. Save progress to `HANDOFF.md` before context gets compacted, then keep going until the task is done.",
  '* Close every browser tab you opened once the work in it is done, unless I ask to keep it or work in it is still pending (for example a form waiting on my code or my submit). </working_style>',
];

export const CLAUDE_STANDING_RULES = `${LINES.join('\n')}\n`;
