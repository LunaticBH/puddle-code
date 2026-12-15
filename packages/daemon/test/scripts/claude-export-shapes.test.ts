import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import {
  createTextScanner,
  describeExport,
  formatReport,
  memberPattern,
  openEntryStream,
  parseArgs,
  urlShape,
} from '../../scripts/claude-export-shapes.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/claude-export-shapes.mjs', import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-export-shapes-'));
  dirs.push(dir);
  return dir;
}

/**
 * Every marker sits where the owner's own words, names or ids would. None may reach the
 * output. They are identifier-shaped on purpose, so a filter that only drops text with
 * spaces would still let them through. All start with `MARKER`, so one check covers all.
 */
const M = {
  title: 'MARKER_title',
  prose: 'MARKER_prose',
  flatText: 'MARKER_flat_text',
  thinking: 'MARKER_thinking',
  toolInputValue: 'MARKER_tool_input_value',
  toolInputKey: 'MARKER_tool_input_key',
  toolResult: 'MARKER_tool_result',
  toolName: 'MARKER_tool_name',
  blockType: 'MARKER_block_type',
  innerType: 'MARKER_inner_type',
  sender: 'MARKER_sender',
  command: 'MARKER_command',
  attachName: 'MARKER_attachment_name.pdf',
  extracted: 'MARKER_extracted_content',
  filesName: 'MARKER_files_name.png',
  artifactId: 'MARKER_artifact_id',
  urlWord: 'MARKER_url_word',
  urlHost: 'MARKER-url-host',
  urlQuery: 'MARKER_url_query',
  tagId: 'MARKER_tag_identifier',
  tagTitle: 'MARKER_tag_title',
  tagBody: 'MARKER_tag_body',
  memberFile: 'MARKER_member_file',
  memberDir: 'MARKER_member_dir',
  longName: 'MARKER_long_name',
  mapKey: 'MARKER_map_key',
  memory: 'MARKER_memory_text',
  projectMemory: 'MARKER_project_memory',
  projectName: 'MARKER_project_name',
  projectFile: 'MARKER_project_file',
  prompt: 'MARKER_prompt_template',
  docName: 'MARKER_doc_name',
  docContent: 'MARKER_doc_content',
  email: 'MARKER_email@example.com',
  userName: 'MARKER_user_name',
  zipFile: 'MARKER_zip_file',
  zipDir: 'MARKER_zip_dir',
  big: 'MARKER_big_string',
  invalid: 'MARKER_invalid_json',
};

function expectNoMarker(output: string, dir?: string): void {
  expect(output).not.toContain('MARKER');
  expect(output.toLowerCase()).not.toContain('marker');
  if (dir) expect(output).not.toContain(dir);
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CHUNK = 64 * 1024;
const BIG_LENGTH = 5 * 1024 * 1024;

/**
 * One assistant text of 5 MiB whose marker, `<antArtifact` tag and claude.ai link each
 * straddle a 64 KiB boundary of the entry's bytes. `start` is where the string's first
 * character sits in the entry. Single quotes keep JSON from escaping the tag.
 */
function bigString(start: number): string {
  const inserts: Array<[number, string]> = [
    [3 * CHUNK, M.big],
    [20 * CHUNK, `<antArtifact type='text/markdown' identifier='x'>`],
    [40 * CHUNK, `https://claude.ai/code/artifact/${uuid(99)} `],
  ];
  let out = '';
  for (const [boundary, text] of inserts) {
    const at = boundary - start - Math.floor(text.length / 2);
    out += 'a'.repeat(at - out.length) + text;
  }
  return out + 'a'.repeat(BIG_LENGTH - out.length);
}

/**
 * 300 links and tags, each one character further along than the last, so some of them
 * straddle every piece boundary the parser hands the scanner, whatever its piece size.
 */
const SHIFTED = 300;
function shiftedText(): string {
  let out = '';
  for (let i = 0; i < SHIFTED; i++) {
    out += `${'b'.repeat(i)}https://claude.ai/share/${uuid(i)} <antArtifact type='text/html'>`;
  }
  return out;
}

function conversationsJson(): string {
  const conversations = [
    {
      uuid: uuid(1),
      name: M.title,
      created_at: '2026-01-01T00:00:00Z',
      chat_messages: [
        {
          uuid: uuid(2),
          sender: 'human',
          text: M.flatText,
          content: [
            {
              type: 'text',
              text:
                `${M.prose} https://claude.ai/artifacts/${uuid(9)}` +
                ` https://claude.ai/${M.urlWord}/${M.artifactId}?${M.urlQuery}=1` +
                ` https://${M.urlHost}.example/x`,
            },
          ],
          attachments: [{ file_name: M.attachName, file_size: 10, extracted_content: M.extracted }],
          files: [{ file_name: M.filesName }],
        },
        {
          uuid: uuid(3),
          sender: 'assistant',
          content: [
            { type: 'thinking', thinking: M.thinking },
            {
              type: 'tool_use',
              name: 'artifacts',
              input: { id: M.toolInputValue, command: 'create', [M.toolInputKey]: 1 },
            },
            {
              type: 'tool_result',
              content: [{ type: 'text', text: M.toolResult }, { type: M.innerType }],
            },
            { type: 'tool_use', name: M.toolName, input: { x: 1 } },
            { type: M.blockType },
            {
              type: 'text',
              text:
                `<antArtifact identifier="${M.tagId}" type="application/vnd.ant.react"` +
                ` title="${M.tagTitle}">${M.tagBody}</antArtifact>` +
                ` https://claude.ai/chat/${uuid(8)}#part`,
            },
            { type: 'tool_use', name: 'artifacts', input: { command: 'update' } },
            { type: 'tool_use', name: 'artifacts', input: { command: M.command } },
          ],
        },
      ],
    },
    { name: '', chat_messages: [{ sender: M.sender, text: '' }] },
    {
      uuid: uuid(4),
      name: 'n',
      chat_messages: [
        {
          uuid: uuid(5),
          sender: 'assistant',
          content: [
            { type: 'text', text: '@@BIG@@' },
            { type: 'text', text: shiftedText() },
          ],
        },
      ],
    },
  ];
  const template = JSON.stringify(conversations);
  const start = template.indexOf('@@BIG@@');
  return template.replace('@@BIG@@', bigString(start));
}

type Entry = [name: string, content: string, compress?: boolean];

/** Names yazl refuses to write. They are patched into the bytes after the fact. */
const PATCHES: Array<[string, string]> = [
  ['ZZ/y', '../y'],
  ['ZZZy', 'C:\\y'],
];

async function writeZip(file: string, entries: Entry[]): Promise<string> {
  const zip = new ZipFile();
  for (const [name, content, compress = true] of entries) {
    zip.addBuffer(Buffer.from(content), name, { compress });
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  let bytes = Buffer.concat(chunks);
  for (const [from, to] of PATCHES) {
    const target = Buffer.from(to);
    for (let at = bytes.indexOf(from); at !== -1; at = bytes.indexOf(from, at + 1)) {
      target.copy(bytes, at);
    }
  }
  bytes = Buffer.from(bytes);
  writeFileSync(file, bytes);
  return file;
}

async function mainZip(): Promise<{ dir: string; file: string }> {
  const dir = scratch();
  const folder = join(dir, M.zipDir);
  mkdirSync(folder);
  const file = await writeZip(join(folder, `${M.zipFile}.zip`), [
    ['conversations.json', conversationsJson()],
    [
      'projects.json',
      JSON.stringify([
        {
          uuid: uuid(6),
          name: M.projectName,
          prompt_template: M.prompt,
          docs: [{ filename: M.docName, content: M.docContent }],
        },
      ]),
    ],
    [
      'memories.json',
      JSON.stringify({
        conversations_memory: M.memory,
        project_memories: { [M.mapKey]: M.projectMemory, [uuid(7)]: 'y' },
      }),
    ],
    ['users.json', JSON.stringify({ full_name: M.userName, email_address: M.email })],
    [`${M.memberDir}/notes.md`, 'x'],
    [`${M.memberFile}.txt`, 'x'],
    ['projects/bad.json', `{"name": "ok", ${M.invalid} }`],
    ['ZZ/y', 'x'],
    ['ZZZy', 'x'],
    [`${M.longName}${'n'.repeat(2000)}`, 'x'],
  ]);
  return { dir, file };
}

async function secondZip(dir: string): Promise<string> {
  return writeZip(join(dir, `${M.zipFile}-2.zip`), [
    [
      'conversations.json',
      JSON.stringify([
        {
          uuid: uuid(10),
          name: 'b',
          chat_messages: [
            { uuid: uuid(11), sender: 'human', content: [{ type: 'text', text: 'hi' }] },
          ],
        },
      ]),
    ],
    [`projects/${M.projectFile}.json`, JSON.stringify({ name: M.projectName })],
  ]);
}

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

type Report = Awaited<ReturnType<typeof describeExport>>;

describe('claude-export-shapes', () => {
  it('prints no owner data in text or JSON, from one ZIP or a split export', async () => {
    const { dir, file } = await mainZip();
    const second = await secondZip(dir);
    for (const files of [[file], [file, second]]) {
      for (const reveal of [false, true]) {
        const report = await describeExport(files, { reveal });
        expectNoMarker(formatReport(report), dir);
        expectNoMarker(formatReport(report, { json: true }), dir);
      }
    }
  });

  it('describes members, key paths and conversation structure', async () => {
    const { file } = await mainZip();
    const report: Report = await describeExport([file]);
    const zip = report.zips[0]!;
    expect(zip).toMatchObject({ zip: 1, status: 'read', entries: 10 });
    expect(zip.members.map((member: { name: string }) => member.name)).toEqual([
      'conversations.json',
      'projects.json',
      'memories.json',
      'users.json',
    ]);
    expect(zip.members[3]).toMatchObject({ name: 'users.json', opened: false });
    expect(zip.members[3]!.uncompressed).toBeGreaterThan(0);
    expect(zip.patterns).toEqual({
      '<dir>/<name>': { count: 1, uncompressed: 1 },
      '<dir>/<name>.md': { count: 1, uncompressed: 1 },
      '<name>': { count: 1, uncompressed: 1 },
      '<name>.txt': { count: 1, uncompressed: 1 },
      'projects/<name>.json': expect.objectContaining({ count: 1 }),
    });
    expect(zip).toMatchObject({ unsafe_names: 2, long_names: 1 });

    const paths = report.key_paths['conversations.json']!;
    expect(paths['(root)']).toMatchObject({
      count: 1,
      types: { array: 1 },
      items: { min: 3, max: 3 },
    });
    expect(paths['[].name']).toMatchObject({ count: 3, types: { string: 3 }, empty: 1 });
    expect(paths['[].uuid']).toMatchObject({ count: 2 });
    expect(paths['[].chat_messages[].content[].input.<key>']).toMatchObject({
      count: 2,
      types: { number: 2 },
    });
    expect(paths['[].chat_messages[].content[].text']!.length.max).toBe(BIG_LENGTH);
    expect(report.key_paths['memories.json']).toHaveProperty(['project_memories.<key>']);
    expect(report.key_paths['memories.json']).toHaveProperty(['project_memories.<uuid>']);
    expect(report.key_paths['projects.json']).toHaveProperty(['[].docs[].content']);

    expect(report.conversations).toEqual({
      count: 3,
      empty_or_missing_name: 1,
      missing_uuid: 1,
      messages: { min: 1, max: 2, total: 4 },
      messages_missing_uuid: 1,
      messages_without_content_blocks: 1,
    });
    expect(report.senders).toEqual({ '<other>': 1, assistant: 2, human: 1 });
    expect(report.block_types).toEqual({
      '<other>': 1,
      text: 4,
      thinking: 1,
      tool_result: 1,
      tool_use: 4,
    });
    expect(report.tool_result_block_types).toEqual({ '<other>': 1, text: 1 });
    expect(report.tool_names).toEqual({ '<other>': 1, artifacts: 3 });
    expect(report.artifact_tool).toEqual({
      input_keys: { '<key>': 1, command: 3, id: 1 },
      commands: { '<other>': 1, create: 1, update: 1 },
    });
    expect(report.ant_artifact).toEqual({
      tags: { 'assistant content': 2 + SHIFTED },
      unclosed: 0,
      attributes: { identifier: 2, title: 1, type: 2 + SHIFTED },
      types: { 'application/vnd.ant.react': 1, 'text/html': SHIFTED, 'text/markdown': 1 },
    });
    expect(report.url_shapes).toEqual({
      'claude.ai/<id>/<id>?<query>': 1,
      'claude.ai/artifacts/<uuid>': 1,
      'claude.ai/chat/<uuid>#<fragment>': 1,
      'claude.ai/code/artifact/<uuid>': 1,
      'claude.ai/share/<uuid>': SHIFTED,
    });
    expect(report.other_host_urls).toBe(1);
    expect(report.problems).toEqual([
      expect.stringMatching(/^projects\/<name>\.json in ZIP 1: not valid JSON after \d+ bytes$/),
    ]);
  });

  it('lists a split export per ZIP and merges its totals', async () => {
    const { dir, file } = await mainZip();
    const report: Report = await describeExport([file, await secondZip(dir)]);
    expect(
      report.zips.map((zip: { zip: number; entries: number }) => [zip.zip, zip.entries]),
    ).toEqual([
      [1, 10],
      [2, 2],
    ]);
    expect(report.zips[1]!.members.map((member: { name: string }) => member.name)).toEqual([
      'conversations.json',
    ]);
    expect(report.zips[1]!.patterns).toEqual({
      'projects/<name>.json': expect.objectContaining({ count: 1 }),
    });
    expect(report.conversations).toMatchObject({
      count: 4,
      messages: { min: 1, max: 2, total: 5 },
    });
    expect(report.senders).toMatchObject({ human: 2 });
    const text = formatReport(report);
    expect(text).toMatch(/^ZIP 1: \d+ bytes, 10 entries$/m);
    expect(text).toMatch(/^ZIP 2: \d+ bytes, 2 entries$/m);
  });

  it('never opens users.json, or a member that is not JSON or has an unsafe name', async () => {
    const { file } = await mainZip();
    const opened: string[] = [];
    await describeExport([file], {
      openEntry(zip: unknown, entry: { fileName: Buffer }) {
        opened.push(entry.fileName.toString('utf8'));
        return openEntryStream(zip, entry);
      },
    });
    expect(opened).toEqual([
      'conversations.json',
      'projects.json',
      'memories.json',
      'projects/bad.json',
    ]);
  });

  it('never opens users.json under another letter case', async () => {
    const dir = scratch();
    const secret = JSON.stringify({ full_name: M.userName, email_address: M.email });
    const file = await writeZip(join(dir, 'case.zip'), [
      ['Users.json', secret],
      ['users.JSON', secret],
      ['projects/USERS.json', secret],
      ['conversations.json', '[]'],
    ]);
    const opened: string[] = [];
    const report: Report = await describeExport([file], {
      openEntry(zip: unknown, entry: { fileName: Buffer }) {
        opened.push(entry.fileName.toString('utf8'));
        return openEntryStream(zip, entry);
      },
    });
    expect(opened).toEqual(['conversations.json']);
    const members = report.zips[0]!.members;
    expect(members.filter((member) => member.name === 'users.json')).toHaveLength(2);
    for (const member of members.filter((entry) => entry.name === 'users.json')) {
      expect(member.opened).toBe(false);
    }
    const output = formatReport(report) + JSON.stringify(report);
    expect(output).not.toContain(M.userName);
    expect(output).not.toContain(M.email);
  });

  it('holds no more than one 64 KiB piece of a 5 MiB string', async () => {
    const { file } = await mainZip();
    let most = 0;
    const report: Report = await describeExport([file], {
      hold(characters: number) {
        most = Math.max(most, characters);
      },
    });
    expect(
      report.key_paths['conversations.json']!['[].chat_messages[].content[].text']!.length.max,
    ).toBe(BIG_LENGTH);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(CHUNK);
  });

  it('stops at the read limit with a fixed message', async () => {
    const { file } = await mainZip();
    const report: Report = await describeExport([file], { readBytes: 1000 });
    expect(report.stopped).toBe('the read limit of 1000 bytes was reached');
    expect(report.zips[0]!.members[0]).toMatchObject({ name: 'conversations.json' });
    expect(formatReport(report)).toMatch(/^stopped: the read limit of 1000 bytes was reached$/m);
  });

  it('prints identifier-shaped hidden names only with --reveal-names', async () => {
    const dir = scratch();
    const longKey = 'k'.repeat(41);
    const file = await writeZip(join(dir, 'reveal.zip'), [
      [
        'conversations.json',
        JSON.stringify([
          {
            uuid: uuid(1),
            name: 'secretlowertitle',
            customfield: 'secretvalue',
            'has space': 1,
            UpperKey: 1,
            'someone@example.com': 1,
            [uuid(2)]: 1,
            [longKey]: 1,
            chat_messages: [
              {
                uuid: uuid(3),
                sender: 'assistant',
                content: [
                  { type: 'voiceblock', text: 'https://secrethost.example/secretpath' },
                  { type: 'tool_use', name: 'mytool', input: { inputkey: 'secretinput' } },
                ],
              },
            ],
          },
        ]),
      ],
    ]);
    const plain = formatReport(await describeExport([file]));
    for (const name of ['customfield', 'voiceblock', 'mytool', 'inputkey']) {
      expect(plain).not.toContain(name);
    }
    const revealed = await describeExport([file], { reveal: true });
    for (const output of [formatReport(revealed), formatReport(revealed, { json: true })]) {
      const lines = output.trimEnd().split('\n');
      expect(lines[0]).toMatch(/^WARNING: --reveal-names/);
      expect(lines[lines.length - 1]).toBe(lines[0]);
      for (const name of ['customfield', 'voiceblock', 'mytool']) expect(output).toContain(name);
      for (const hidden of [
        'has space',
        'UpperKey',
        'someone@example.com',
        uuid(2),
        longKey,
        'secretlowertitle',
        'secretvalue',
        'secretinput',
        'secrethost',
        'secretpath',
      ]) {
        expect(output).not.toContain(hidden);
      }
    }
  });

  it('prints byte-identical output for two runs', async () => {
    const { dir, file } = await mainZip();
    const second = await secondZip(dir);
    const first = formatReport(await describeExport([file, second]), { json: true });
    const again = formatReport(await describeExport([file, second]), { json: true });
    expect(again).toBe(first);
  });

  it('runs as a command and keeps its output free of owner data', async () => {
    const { dir, file } = await mainZip();
    const second = await secondZip(dir);
    const text = run([file, second]);
    expect(text.status).toBe(0);
    expect(text.stderr).toBe('');
    expect(text.stdout).toMatch(/^ZIP 2: \d+ bytes, 2 entries$/m);
    expectNoMarker(text.stdout + text.stderr, dir);
    const json = run([file, '--json']);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ reveal_names: false });
    expectNoMarker(json.stdout + json.stderr, dir);
    expect(run([file, second]).stdout).toBe(text.stdout);
  });

  it('refuses bad input with fixed text and never echoes a path', async () => {
    const dir = scratch();
    const folder = join(dir, M.zipDir);
    mkdirSync(folder);
    const notZip = join(folder, `${M.zipFile}.zip`);
    writeFileSync(notZip, `${M.invalid} not a zip`);
    const missing = join(folder, `${M.zipFile}-missing.zip`);

    const none = run([]);
    expect(none.status).toBe(2);
    expect(none.stderr).toMatch(/^claude-export-shapes: usage: /);

    const gone = run([missing]);
    expect(gone.status).toBe(2);
    expect(gone.stderr).toBe('claude-export-shapes: ZIP 1: not found\n');

    const folderArg = run([folder]);
    expect(folderArg.status).toBe(2);
    expect(folderArg.stderr).toBe('claude-export-shapes: ZIP 1: not a regular file\n');

    const bad = run([notZip]);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
    expect(bad.stderr).toBe('claude-export-shapes: ZIP 1: not a readable ZIP\n');

    const { file } = await mainZip();
    const mixed = run([file, notZip]);
    expect(mixed.status).toBe(0);
    expect(mixed.stdout).toMatch(/^ZIP 2: not a readable ZIP$/m);

    for (const result of [none, gone, folderArg, bad, mixed]) {
      expectNoMarker(result.stdout + result.stderr, dir);
    }
    expect(parseArgs(['--unknown', 'a.zip'])).toHaveProperty('error');
    expect(parseArgs(Array.from({ length: 17 }, (_, i) => `${i}.zip`))).toEqual({
      error: 'at most 16 ZIPs at once',
    });
  });
});

describe('member names', () => {
  it('prints fixed names and patterns, never other names', () => {
    const shape = (name: string, reveal = false) =>
      memberPattern(Buffer.from(name), { reveal }) as {
        pattern?: string;
        unsafe?: boolean;
        long?: boolean;
      };
    expect(shape('conversations.json')).toMatchObject({
      pattern: 'conversations.json',
      unsafe: false,
    });
    expect(shape('projects/Some Name.json').pattern).toBe('projects/<name>.json');
    expect(shape('projects/').pattern).toBe('projects/');
    expect(shape('a/b/c.weird').pattern).toBe('<dir>/<dir>/<name>.<ext>');
    expect(shape('../x')).toMatchObject({ pattern: '<dir>/<name>', unsafe: true });
    expect(shape('C:\\x')).toMatchObject({ pattern: '<name>', unsafe: true });
    expect(shape('/abs.json')).toMatchObject({ unsafe: true });
    expect(shape('n'.repeat(1025))).toEqual({ long: true });
    expect(shape('notes/readme.md', true).pattern).toBe('notes/readme.md');
    expect(shape('Notes/ReadMe.md', true).pattern).toBe('<dir>/<name>.md');
  });
});

describe('text scanning', () => {
  const text =
    'see https://claude.ai/artifacts/' +
    uuid(1) +
    '. and <antArtifact identifier="a" type="text/html" title="t">body</antArtifact>' +
    ' then (https://other.example/p) and https://claude.ai/share/abc?x=1';

  function scan(pieces: string[]) {
    const urls: Array<string | null> = [];
    const tags: unknown[] = [];
    const scanner = createTextScanner({
      url: (shape: string | null) => urls.push(shape),
      tag: (tag: unknown) => tags.push(tag),
    });
    for (const piece of pieces) scanner.push(piece);
    scanner.end();
    return { urls, tags };
  }

  it('finds the same URLs and tags wherever the text is split', () => {
    const whole = scan([text]);
    expect(whole.urls).toEqual([
      'claude.ai/artifacts/<uuid>',
      null,
      'claude.ai/share/<id>?<query>',
    ]);
    expect(whole.tags).toEqual([
      { names: ['identifier', 'type', 'title'], type: 'text/html', closed: true },
    ]);
    for (let cut = 1; cut < text.length; cut++) {
      expect(scan([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    }
    expect(scan([...text])).toEqual(whole);
  });

  it('shapes URLs without printing hosts, ids, queries or fragments', () => {
    expect(urlShape(`claude.ai/code/artifact/${uuid(1)}`)).toBe('claude.ai/code/artifact/<uuid>');
    expect(urlShape('CLAUDE.AI/chat/abc#frag')).toBe('claude.ai/chat/<id>#<fragment>');
    expect(urlShape('claude.site/artifacts/xyz')).toBe('claude.site/artifacts/<id>');
    expect(urlShape('claude.ai')).toBe('claude.ai');
    expect(urlShape('user@claude.ai/x')).toBeNull();
    expect(urlShape('example.com/claude.ai')).toBeNull();
    expect(urlShape('claude.ai/a/b/c/d/e/f/g/h/i/j')).toBe(
      'claude.ai/<id>/<id>/<id>/<id>/<id>/<id>/<id>/<id>/<more>',
    );
    expect(urlShape('claude.ai/chat/partial', true)).toBe('claude.ai/chat/<more>');
  });
});
