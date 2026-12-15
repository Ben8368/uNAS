import { registerTaskWakeup } from '@kernel/tasks';
import { registerWorkspaceCommands, registerWorkspaceEvents } from '@kernel/ipc';
import { openTaskStore } from '@kernel/persistence';

export type BackgroundContext = {
  appId: string;
  schedule: (active: boolean) => Promise<void>;
  openStore: <T>(migrate: () => Promise<T>) => ReturnType<typeof openTaskStore<T>>;
};

// 由组装器绑定清单 ID，后台应用无需自行命名消息、队列或闹钟。
export function startBackground<C extends { type: string }, R>(id: string, create: (context: BackgroundContext) => {
  commands: ReadonlySet<string>;
  command: (command: C) => Promise<R>;
  kick: () => Promise<void>;
}) {
  try {
    registerTaskWakeup(`${id}-resume`, schedule => {
      const notify = registerWorkspaceEvents(id);
      const app = create({
        appId: id,
        schedule,
        openStore<T>(migrate: () => Promise<T>) {
          // 沿用已发布工作流的数据库命名规则。
          const store = openTaskStore(`auto-oai-${id}`, migrate);
          return { load: store.load, async save(state: T) { await store.save(state); notify(); } };
        },
      });
      registerWorkspaceCommands(id, app.commands, app.command);
      return async () => app.kick();
    });
  } catch (error) {
    console.error(`应用后台启动失败：${id}`, error);
  }
}
