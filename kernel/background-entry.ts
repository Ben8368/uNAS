import './background';
import { copyDiagnostics } from './hal/offscreen';
import { registerWorkspaceCommands, startRouter } from './ipc/workspace-ipc';
import { powerStatus, restorePolicy, setPolicy } from './runtime/power';
import { checkExtensionUpdate } from './loader/extension-updates';
import { clearDiagnostics, readDiagnostics } from './hal/diagnostics';
import { getDiagnosticConnection, registerDiagnosticConnection, setDiagnosticReader } from './ipc/diagnostic-connection';
import './runtime/supervisor';

registerWorkspaceCommands('kernel', new Set(['status', 'policy', 'copy']), async (command: { type: string; value?: string }) => {
  await restorePolicy();
  if (command.type === 'copy') await copyDiagnostics(JSON.stringify(powerStatus(), null, 2));
  return command.type === 'policy' ? setPolicy(command.value) : powerStatus();
});
registerWorkspaceCommands('kernel', new Set(['extension-update']), checkExtensionUpdate);
registerWorkspaceCommands('diagnostics', new Set(['read']), async () => readDiagnostics());
registerWorkspaceCommands('diagnostics', new Set(['clear']), clearDiagnostics);
registerWorkspaceCommands('diagnostics', new Set(['connection']), getDiagnosticConnection);
registerWorkspaceCommands('diagnostics', new Set(['authorize']), async (command: { type: string; value: unknown }) =>
  setDiagnosticReader(command.value));
registerDiagnosticConnection();
startRouter();
