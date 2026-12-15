import { authorizeLaunch } from '@kernel/packages';
import type { Artifact } from '@kernel/protocol';
import { type LocationDefinition, locationAppId } from './definition';
import { search, vision } from './drivers';
export { authorizeDriver as getSiteAdapter } from '@webos/driver-sdk/authorize';

export async function getLocationWorkflow(pinned?: Artifact) {
  const { app, executable } = await authorizeLaunch(locationAppId, pinned);
  if (executable.runtime !== 'workflow') throw new Error('此应用需要地点核验工作流。');
  const artifact: Artifact = { entry: app.entry, manifestText: app.manifestText, source: app.source };
  const { dependencies } = executable;
  if (dependencies.length && ![search, vision].every(driver => dependencies.includes(driver.id))) {
    throw new Error('签名工作流未声明所需的驱动。');
  }
  return { artifact, dependencies, definition: executable.definition as LocationDefinition };
}
