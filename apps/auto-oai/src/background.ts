import type { BackgroundContext } from '@webos/app-runtime/background';
import { createLocationController } from './controller';
import type { Command, QueueView } from './state';
import { openQueueStore } from './store';

export function createBackground(context: BackgroundContext) {
  const controller = createLocationController(openQueueStore(context), context.schedule, undefined, context.appId);
  return {
    commands: new Set(['read', 'start', 'pause', 'recover', 'recover-generation', 'add', 'retry', 'reset-upload', 'settings']),
    async command(command: Command): Promise<{ queue: QueueView }> {
      const { appArtifacts, generationArtifacts, ...queue } = await controller.command(command);
      return { queue };
    },
    kick: controller.kick,
  };
}
