import { describe, expect, it } from 'vitest';
import { chatEntry as e } from '../../src/dev/preview/chat';
import type { ChatTool } from '../../src/features/chat/state/turns';
import {
  TOOL_TEXT,
  activityHeadline,
  inputPreview,
  mcpTool,
  pathBasename,
  resultPreview,
  toolLabel,
  toolState,
} from '../../src/features/chat/tool-summary';

const call = (name: string, summary: string | null, extra = {}) =>
  e.toolCall(`c-${name}`, 1, `t-${name}`, name, summary, 'msg', extra);
const result = (head: string, extra = {}) => e.toolResult('r', 2, 't', head, extra);
const tool = (
  callEntry: ReturnType<typeof call> | null,
  resultEntry: ReturnType<typeof result> | null,
): ChatTool => ({
  id: callEntry?.id ?? resultEntry?.id ?? 'x',
  call: callEntry,
  result: resultEntry,
  agent_id: null,
});

describe('path basenames', () => {
  it('takes the last part of a POSIX path', () => {
    expect(pathBasename('/home/someone/project/src/app.ts')).toBe('app.ts');
    expect(pathBasename('src/app.ts')).toBe('app.ts');
    expect(pathBasename('app.ts')).toBe('app.ts');
    expect(pathBasename('/home/someone/project/src/')).toBe('src');
  });

  it('takes the last part of a Windows path, with either separator', () => {
    expect(pathBasename('C:\\Users\\someone\\project\\src\\app.ts')).toBe('app.ts');
    expect(pathBasename('C:/Users/someone/project/app.ts')).toBe('app.ts');
    expect(pathBasename('\\\\server\\share\\notes.md')).toBe('notes.md');
    expect(pathBasename('D:\\project\\src\\')).toBe('src');
  });

  it('keeps a path that has no last part', () => {
    expect(pathBasename('C:\\')).toBe('C:\\');
    expect(pathBasename('/')).toBe('/');
    expect(pathBasename('')).toBe('');
  });
});

describe('MCP tool names', () => {
  it('splits the server from the tool at the first double underscore', () => {
    expect(mcpTool('mcp__github__create_issue')).toEqual({
      server: 'github',
      tool: 'create_issue',
    });
    expect(mcpTool('mcp__claude_ai_Mail__search_threads')).toEqual({
      server: 'claude_ai_Mail',
      tool: 'search_threads',
    });
    expect(mcpTool('mcp__plugin_tools_docs__fetch__page')).toEqual({
      server: 'plugin_tools_docs',
      tool: 'fetch__page',
    });
  });

  it('refuses names that are not MCP tools', () => {
    expect(mcpTool('Read')).toBeNull();
    expect(mcpTool('mcp__onlyserver')).toBeNull();
    expect(mcpTool('mcp____tool')).toBeNull();
    expect(mcpTool('mcp__server__')).toBeNull();
  });

  it('names the tool and its server', () => {
    expect(toolLabel(call('mcp__github__create_issue', null)).text).toBe('create_issue on github');
  });
});

describe('tool labels', () => {
  it('names a file tool by the file, with the whole path in the tooltip', () => {
    const path = 'C:\\Users\\someone\\project\\src\\app.ts';
    expect(toolLabel(call('Read', path))).toEqual({ text: 'Read app.ts', title: path });
    expect(toolLabel(call('Edit', '/srv/project/README.md')).text).toBe('Edited README.md');
    expect(toolLabel(call('MultiEdit', '/srv/project/a.ts')).text).toBe('Edited a.ts');
    expect(toolLabel(call('Write', '/srv/project/new.ts')).text).toBe('Wrote new.ts');
    expect(toolLabel(call('NotebookEdit', 'D:\\nb\\analysis.ipynb')).text).toBe(
      'Edited analysis.ipynb',
    );
  });

  it('names a shell command, and says when it ran in PowerShell', () => {
    expect(toolLabel(call('Bash', 'pnpm test')).text).toBe('Ran pnpm test');
    expect(toolLabel(call('PowerShell', 'Get-ChildItem -Recurse')).text).toBe(
      'Ran Get-ChildItem -Recurse in PowerShell',
    );
    expect(toolLabel(call('PowerShell', null)).text).toBe('Ran a PowerShell command');
    expect(toolLabel(call('Bash', null)).text).toBe('Ran a command');
  });

  it('names searches, fetches and subagents', () => {
    expect(toolLabel(call('Grep', 'TODO')).text).toBe('Searched for TODO');
    expect(toolLabel(call('Glob', 'src/**/*.ts')).text).toBe('Listed src/**/*.ts');
    expect(toolLabel(call('WebSearch', 'zod discriminated unions')).text).toBe(
      'Searched the web for zod discriminated unions',
    );
    expect(toolLabel(call('WebFetch', 'https://example.com/docs/page'))).toEqual({
      text: 'Fetched example.com',
      title: 'https://example.com/docs/page',
    });
    expect(toolLabel(call('WebFetch', 'not a url')).text).toBe('Fetched not a url');
    expect(toolLabel(call('Agent', 'Review the diff')).text).toBe('Subagent: Review the diff');
    expect(toolLabel(call('Skill', 'pdf')).text).toBe('Used the pdf skill');
  });

  it('falls back to the name, then to a fixed phrase', () => {
    expect(toolLabel(call('TodoWrite', null)).text).toBe('TodoWrite');
    expect(toolLabel(call('Custom', 'one line')).text).toBe('Custom one line');
    expect(toolLabel(call('', null)).text).toBe('A tool');
    expect(toolLabel(null).text).toBe('A tool');
  });
});

describe('tool input previews', () => {
  it('pretty-prints a whole input', () => {
    const whole = call('Bash', 'ls', {
      input_preview: '{"command":"ls"}',
      input_bytes: 16,
    });
    expect(inputPreview(whole)).toEqual({ text: '{\n  "command": "ls"\n}', cut: false });
  });

  it('says "Shown in part" when the daemon cut the preview', () => {
    const preview = '{"content":"' + 'x'.repeat(40);
    const cut = call('Write', '/a.ts', { input_preview: preview, input_bytes: 4000 });
    expect(inputPreview(cut)).toEqual({ text: preview, cut: true });
    expect(TOOL_TEXT.cut).toMatch(/^Shown in part/);
  });

  it('says "Shown in part" when the reader cut the input', () => {
    const cut = call('Write', '/a.ts', { input_preview: '{"content":"x…"}', input_bytes: null });
    expect(inputPreview(cut).cut).toBe(true);
  });

  it('counts the preview in UTF-8 bytes, as the daemon does', () => {
    const preview = '{"q":"é"}';
    expect(inputPreview(call('Grep', 'é', { input_preview: preview, input_bytes: 10 })).cut).toBe(
      false,
    );
  });
});

describe('tool results', () => {
  it('shows a whole result as it is', () => {
    expect(resultPreview(result('done'))).toEqual({ text: 'done', cut: false, notes: [] });
  });

  it('marks the gap between the head and the tail and says it is shown in part', () => {
    const head = 'a'.repeat(4096);
    const tail = 'z'.repeat(1024);
    const preview = resultPreview(result(head, { tail, gap: true, total_bytes: 9000 }));
    expect(preview.text).toBe(`${head}\n…\n${tail}`);
    expect(preview.cut).toBe(true);
  });

  it('joins a head and tail that meet with nothing between them', () => {
    const head = 'a'.repeat(4096);
    const tail = 'z'.repeat(200);
    expect(resultPreview(result(head, { tail, gap: false, total_bytes: 4296 }))).toEqual({
      text: head + tail,
      cut: false,
      notes: [],
    });
  });

  it('keeps a whole result with Windows line endings whole, though its size counts each \\r', () => {
    // 500 lines: 4,499 bytes shown with \n, 4,998 as written with \r\n.
    const text = Array.from({ length: 500 }, (_, i) => `line ${String(i).padStart(3, '0')}`).join(
      '\n',
    );
    const head = text.slice(0, 4096);
    const tail = text.slice(4096);
    expect(resultPreview(result(head, { tail, gap: false, total_bytes: 4998 }))).toEqual({
      text,
      cut: false,
      notes: [],
    });
    // Head only: nothing after the head, so no gap whatever the size says.
    expect(resultPreview(result('a\nb', { total_bytes: 4 })).cut).toBe(false);
  });

  it('falls back to the kept size on a host before fork 58, which sends no gap', () => {
    const head = 'a'.repeat(4096);
    const meets = resultPreview(result(head, { tail: 'z'.repeat(200), total_bytes: 4296 }));
    expect(meets).toEqual({ text: head + 'z'.repeat(200), cut: false, notes: [] });
    const gap = resultPreview(result(head, { tail: 'z'.repeat(1024), total_bytes: 9000 }));
    expect(gap.text).toBe(`${head}\n…\n${'z'.repeat(1024)}`);
    expect(gap.cut).toBe(true);
  });

  it('says it is shown in part when the reader cut it', () => {
    expect(resultPreview(result('abc', { cut: true, total_bytes: 3 })).cut).toBe(true);
  });

  it('names what the chat cannot show, never its content', () => {
    const preview = resultPreview(
      result('', {
        images: 2,
        references: ['Read', 'Grep'],
        documents: { count: 1, media_types: ['application/pdf'] },
        unknown_items: 3,
        is_error: true,
        interrupted: true,
      }),
    );
    expect(preview.notes).toEqual([
      '2 images',
      '1 document (application/pdf)',
      'Loaded Read, Grep',
      '3 items the chat cannot show',
    ]);
  });
});

describe('activity headlines', () => {
  it('names a single tool by what it did', () => {
    expect(activityHeadline([tool(call('Read', '/a/b.ts'), result('x'))])).toBe('Read b.ts');
    expect(activityHeadline([tool(call('Bash', 'make'), null)])).toBe('Ran make. Running');
    expect(activityHeadline([tool(call('Bash', 'make'), result('x', { is_error: true }))])).toBe(
      'Ran make. Failed',
    );
  });

  it('names several tools once each, with what still runs and what failed', () => {
    const tools = [
      tool(call('Read', '/a'), result('x')),
      tool(call('Glob', '*'), result('x', { is_error: true })),
      tool(call('Bash', 'make'), null),
    ];
    expect(activityHeadline(tools)).toBe('Used Read, Glob, Bash. Running Bash. 1 failed');
    expect(activityHeadline(tools.slice(0, 1).concat(tools.slice(0, 1)))).toBe('Used Read');
  });

  it('names an MCP tool by its own name among several', () => {
    const tools = [
      tool(call('Read', '/a'), result('x')),
      tool(call('mcp__docs__search', null), result('x')),
    ];
    expect(activityHeadline(tools)).toBe('Used Read, search');
  });

  it('gives each tool a state', () => {
    expect(toolState(tool(call('Bash', 'x'), null))).toBe('running');
    expect(toolState(tool(call('Bash', 'x'), result('x')))).toBe('done');
    expect(toolState(tool(call('Bash', 'x'), result('x', { is_error: true })))).toBe('failed');
    expect(toolState(tool(call('Bash', 'x'), result('x', { interrupted: true })))).toBe(
      'interrupted',
    );
    expect(toolState(tool(null, result('x')))).toBe('done');
  });
});
