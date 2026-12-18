import { disk, installed, update, type Disk } from '../loader/image';
import { bootSlots, installLocalImage, restorePreviousSlot } from '../recovery/system-recovery';
import { desktop } from '../runtime/desktop';
import { invoke } from '../ipc/workspace-ipc';
import type { getDiagnosticConnection, setDiagnosticReader } from '../ipc/diagnostic-connection';

import { panel, reset, start, file, bar, wait, progress, initial, demo } from './presentation';

async function activate(state: Disk) {
  for (const slot of bootSlots(state)) {
    const previous = state.active;
    const trial = state.pending === slot;
    let view: ReturnType<typeof desktop>;
    try {
      const image = await installed(state, slot);
      progress(84, '正在启动 WebOS v' + image.meta.version + ' · ' + slot);
      view = desktop(image);
      await view.ready;
      state.active = slot;
      delete state.pending;
      await disk.save(state);
      progress(94, '正在启动系统服务');
      await invoke('kernel.dispatch', { digest: image.meta.sha256 });
      progress(100, 'uNAS 已就绪');
      await wait(300);
      panel.hidden = true;
      view.iframe.hidden = false;
      document.title = 'uNAS';
      return true;
    } catch (error) {
      view?.close();
      progress(78, '系统槽 ' + slot + ' 启动失败，' + error.message, true);
      await restorePreviousSlot(state, slot, previous, trial);
    }
  }
  return false;
}

const lock = <T>(fn: () => Promise<T>) => navigator.locks.request('webkernel-install', fn);

async function showLogReaderRecovery() {
  const revoke = document.querySelector<HTMLButtonElement>('#revoke-log-reader');
  const status = document.querySelector<HTMLElement>('#log-reader-status');
  if (!revoke.hidden) return;
  revoke.hidden = status.hidden = false;
  revoke.disabled = true;
  let connection: Awaited<ReturnType<typeof getDiagnosticConnection>>;
  try {
    connection = await invoke('diagnostics.connection');
  } catch {
    status.textContent = '无法读取日志扩展授权，请重新加载页面。';
    return;
  }
  const describe = () => connection.reader ? '当前获准扩展 ' + connection.reader : '当前没有日志扩展授权';
  status.textContent = describe();
  revoke.disabled = !connection.reader;
  revoke.onclick = async () => {
    revoke.disabled = true;
    try {
      const result = await invoke<Awaited<ReturnType<typeof setDiagnosticReader>>>('diagnostics.authorize', {
        value: { reader: '', revision: connection.revision },
      });
      connection = result;
      status.textContent = result.updated ? '已撤销日志扩展授权' : '授权已更改，请核对后重试。' + describe();
    } catch (error) {
      status.textContent = '无法撤销日志扩展授权。' + error.message;
    } finally {
      revoke.disabled = !connection.reader;
    }
  };
}

async function boot(manual?: File) {
  initial();
  reset.disabled = start.disabled = true;
  let checked = false;
  let mountedDigest: string | undefined;
  try {
    await lock(async () => {
      const state = await disk.load();
      if (manual) await installLocalImage(state, manual, progress);
      if (!(await activate(state))) {
        if (manual) throw new Error('本地系统启动失败。');
        await update(state, progress);
        checked = true;
        if (!(await activate(state))) throw new Error('请安装有效的签名系统镜像。');
      }
      mountedDigest = (await installed(state)).meta.sha256;
    });
    if (checked) return;
    void lock(async () => {
      const state = await disk.load();
      try {
        await update(state);
      } finally {
        const current = await installed(state).catch(() => null);
        if (state.pending || !current || current.meta.sha256 !== mountedDigest) location.reload();
      }
    }).catch((error) => console.warn('系统更新检查失败', error));
  } catch (error) {
    progress(bar.value, error.message, true);
    reset.disabled = start.disabled = false;
    void showLogReaderRecovery();
  }
}

initial();
if (location.hash === '#demo' || location.protocol === 'file:') demo();
else {
  reset.textContent = '重新启动';
  start.textContent = '选择本地 PAT';
  reset.onclick = () => void boot();
  start.onclick = () => file.click();
  file.onchange = () => {
    const selected = file.files[0];
    file.value = '';
    if (selected) void boot(selected);
  };
  if (location.hash !== '#recovery') void boot();
  else {
    progress(0, '恢复模式 · 可重新启动或安装本地签名镜像');
    void showLogReaderRecovery();
  }
}
