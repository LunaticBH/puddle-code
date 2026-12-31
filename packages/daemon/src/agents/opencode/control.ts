import type { LifecycleLaunchContext } from '../adapter.js';
import { needsStandalone } from './server.js';
import { interactiveResource } from '../interactive/control.js';

export async function prepareOpenCodeInteractive(context: LifecycleLaunchContext) {
  // OpenCode 2 clients otherwise discover/start an account-wide background
  // server. A private server must end with this runtime, including fallback.
  const standalone = await needsStandalone(context.env);
  const args = standalone ? ['--standalone', ...context.args] : context.args;
  if (!context.writeInput) {
    context.reportLifecycleUnavailable?.();
    return { args, dispose() {} };
  }
  return interactiveResource({ ...context, args }, context.account.config_dir, '\x1b');
}
