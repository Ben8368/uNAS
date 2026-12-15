import './background';
import { copyDiagnostics } from './hal/offscreen';
import { registerWorkspaceCommands, startRouter } from './ipc/workspace-ipc';
import { powerStatus, restorePolicy, setPolicy } from './runtime/power';
import { checkExtensionUpdate } from './loader/extension-updates';
import './runtime/supervisor';

registerWorkspaceCommands('kernel', new Set(['status', 'policy', 'copy']), async (command: { type: string; value?: string }) => {
  await restorePolicy();
  if (command.type === 'copy') await copyDiagnostics(JSON.stringify(powerStatus(), null, 2));
  return command.type === 'policy' ? setPolicy(command.value) : powerStatus();
});
registerWorkspaceCommands('kernel', new Set(['extension-update']), checkExtensionUpdate);
startRouter();
