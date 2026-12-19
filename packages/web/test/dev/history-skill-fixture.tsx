import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import {
  PROTOCOL_VERSION,
  accountSchema,
  profileSettingsSchema,
  type HistorySkillReport,
} from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { Toaster } from '../../src/components/ui/sonner';
import { SessionsSection } from '../../src/features/settings/sections/sessions';
import { HistorySkillRow } from '../../src/features/settings/sections/history-skill-row';
import { selectProfile } from '../../src/features/profile/profile-store';
import { applyTheme } from '../../src/lib/appearance/theme';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { config, profile, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: Settings → Sessions with the history skill line (28.84,
 * memory and history M14b). Two Claude Code accounts, `work` (1) and
 * `personal` (2), whose report states come from `state.scenario`, read at each
 * report request (`?scenario=` sets it at load, default `quiet`).
 * `?protocol=28.N` serves that protocol. `?remote=1` mounts the row alone with
 * `remote`, since the preview is never remote. `state.hold` holds report
 * replies until `release()`. `state.failPatch` answers the next settings PATCH
 * 500 and stores nothing. Report and settings GETs are counted, PATCH bodies
 * recorded. The query client keeps the app's retry and staleness with
 * TanStack's own focus and reconnect reads on, so only the report's own
 * options keep it from those reads.
 */
const accounts = ['work', 'personal'].map((label, index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: 'claude-code',
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: profile.created_at,
  }),
);

type Report = Omit<HistorySkillReport, 'enabled' | 'accounts'> & {
  states: [string, string];
};
const both = (state: string): [string, string] => [state, state];
const SCENARIOS: Record<string, Report | 'error' | 'invalid'> = {
  'all-on': { shared: 'off', accounts_cut: false, states: ['install_due', 'edited'] },
  'all-off': { shared: 'off', accounts_cut: false, states: ['removal_due', 'edited'] },
  refused: { shared: 'off', accounts_cut: false, states: ['link_refused', 'blocked'] },
  foreign: { shared: 'off', accounts_cut: false, states: ['foreign', 'ledger_unreadable'] },
  owner: { shared: 'off', accounts_cut: false, states: ['owner_skill', 'failed'] },
  'shared-conflict': { shared: 'conflict', accounts_cut: false, states: both('installed') },
  'shared-failed': { shared: 'failed', accounts_cut: false, states: both('installed') },
  cut: { shared: 'off', accounts_cut: true, states: both('installed') },
  quiet: { shared: 'clear', accounts_cut: false, states: both('installed') },
  error: 'error',
  invalid: 'invalid',
};

export function mountHistorySkillFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const params = new URLSearchParams(window.location.search);
  const scenario = params.get('scenario') ?? 'quiet';
  if (!(scenario in SCENARIOS)) throw new Error(`No history skill scenario ${scenario}`);
  const [major, minor] = (params.get('protocol') ?? '').split('.').map(Number);
  const protocol = major && minor !== undefined ? { major, minor } : PROTOCOL_VERSION;
  const remote = params.get('remote') === '1';

  const state = { scenario, hold: false, failPatch: false };
  const counts = { reportReads: 0, settingsReads: 0 };
  const patches: Record<string, unknown>[] = [];
  const held: Array<() => void> = [];
  let settings: Record<string, unknown> = {
    ...profileSettingsSchema.parse({}),
    historySkill: scenario !== 'all-off',
  };
  const settingsPath = `/api/profiles/${profile.id}/settings`;
  const reportPath = `/api/profiles/${profile.id}/history-skill`;

  const report = (): Response => {
    const chosen = SCENARIOS[state.scenario];
    if (chosen === undefined) throw new Error(`No history skill scenario ${state.scenario}`);
    if (chosen === 'error')
      return Response.json(
        { error: { code: 'host_maintenance', message: 'This profile is being deleted.' } },
        { status: 503 },
      );
    const states: [string, string] =
      chosen === 'invalid' ? ['installed', 'unknown'] : chosen.states;
    return Response.json({
      enabled: settings['historySkill'] === true,
      shared: chosen === 'invalid' ? 'off' : chosen.shared,
      accounts: accounts.map((account, index) => ({
        account_id: account.id,
        label: account.label,
        state: states[index],
      })),
      accounts_cut: chosen === 'invalid' ? false : chosen.accounts_cut,
    });
  };

  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET' && path === '/api/version')
        return Response.json({ ...version, protocol });
      if (method === 'GET' && path === '/api/profiles') return Response.json([profile]);
      if (method === 'GET' && path === '/api/config') return Response.json(config);
      if (method === 'GET' && path === settingsPath) {
        counts.settingsReads += 1;
        return Response.json(settings);
      }
      if (method === 'PATCH' && path === settingsPath) {
        const patch = (typeof body === 'string' ? JSON.parse(body) : body) as Record<
          string,
          unknown
        >;
        patches.push(patch);
        if (state.failPatch) {
          state.failPatch = false;
          return Response.json(
            { error: { code: 'internal', message: 'The fixture refused this change.' } },
            { status: 500 },
          );
        }
        settings = { ...settings, ...patch };
        return Response.json(settings);
      }
      if (method === 'GET' && path === reportPath) {
        counts.reportReads += 1;
        if (state.hold) await new Promise<void>((resolve) => held.push(resolve));
        return report();
      }
      if (method === 'GET') return Response.json([]);
      throw new Error(`History skill fixture has no ${method} ${path}`);
    },
    socket: () => {
      throw new Error('History skill fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);

  // A remount changes the key, which unmounts and mounts the section, as a reopening does.
  let generation = 0;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function Section() {
    const key = useSyncExternalStore(subscribe, () => generation);
    return (
      <div key={key} data-sessions-section className="max-w-2xl">
        {remote ? (
          <HistorySkillRow profileId={profile.id} protocol={protocol} remote />
        ) : (
          <SessionsSection />
        )}
      </div>
    );
  }

  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5_000 } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <main className="min-h-screen bg-surface p-5">
          <Section />
        </main>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    profile: profile.id,
    state,
    get reportReads() {
      return counts.reportReads;
    },
    get settingsReads() {
      return counts.settingsReads;
    },
    patches,
    release: () => held.splice(0).forEach((resolve) => resolve()),
    remount: () => {
      generation += 1;
      listeners.forEach((listener) => listener());
    },
    focus: () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    },
    reconnect: () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    },
    theme: (theme: 'light' | 'dark') => applyTheme(theme),
  };
}
