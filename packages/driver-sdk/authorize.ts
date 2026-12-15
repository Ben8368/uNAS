import { authorizeLaunch } from '@kernel/packages';
import type { Artifact } from '@kernel/protocol';

export async function authorizeDriver<T extends { id: string }>(
  driver: { id: string; validate: (source: string, id: string) => T }, pinned?: Artifact,
) {
  const { id } = driver;
  const { app, executable } = await authorizeLaunch(id, pinned);
  // 宿主按同一份生成清单调用本地验证器，远程入口只能提供数据。
  const adapter = executable.runtime === 'site-adapter' ? executable.adapter as T : undefined;
  if (!adapter || adapter.id !== id || app.entry.id !== id) throw new Error('网站适配包与驱动不匹配。');
  const artifact: Artifact = { entry: app.entry, manifestText: app.manifestText, source: app.source };
  return { artifact, adapter };
}
