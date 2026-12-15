import { localStorageArea } from '@kernel/browser'
import { migrateLegacy, type Queue } from './state';
import type { TaskStore } from '@kernel/tasks';
import type { BackgroundContext } from '@webos/app-runtime/background';

export type QueueStore = TaskStore<Queue>;

export function openQueueStore(context: BackgroundContext): QueueStore {
  return context.openStore(async () => {
    const { locationChecker_v1 } = await localStorageArea.get('locationChecker_v1');
    return migrateLegacy(locationChecker_v1);
  });
}
