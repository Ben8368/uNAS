import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from '@product/workflows';

export async function mountWorkflow(id: string, container: HTMLElement, signal: AbortSignal) {
  const view = desktop.find(item => item.id === id);
  if (!view) throw new Error('此构建没有对应的工作流界面。');
  const { default: App } = await view.load();
  signal.throwIfAborted();
  const root = createRoot(container, { onUncaughtError() {
    container.textContent = '应用界面异常，请关闭后重试。';
  } });
  root.render(createElement(App));
  return () => root.unmount();
}
