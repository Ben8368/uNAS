import { disk, limit, stage, type Disk, type Slot } from '../loader/image';

export function bootSlots(state: Disk): Slot[] {
  const slots = [state.pending, state.active, 'A', 'B'] as const;
  return [...new Set(slots)].filter((slot): slot is Slot => Boolean(slot && state.slots[slot]));
}

export async function installLocalImage(state: Disk, file: File, report: (value: number, message: string) => void) {
  if (file.size > limit) throw new Error('镜像超过 16 MiB。');
  report(60, '正在验证本地镜像');
  await stage(state, await file.text());
  await disk.save(state);
}

export async function restorePreviousSlot(state: Disk, failed: Slot, previous: Slot | undefined, trial: boolean) {
  state.active = previous;
  // 只丢弃首次试启动失败的候选镜像，保留已验证的系统槽。
  if (trial) {
    state.failed = state.fence;
    delete state.slots[failed];
  }
  delete state.pending;
  await disk.save(state);
}
