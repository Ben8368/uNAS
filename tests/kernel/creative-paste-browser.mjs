import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { uploadReference, submitImage, readImageTask } from '../../drivers/tec-creative/client.ts';

test('Chromium 原生剪贴板和本地文件进入生图参考图队列', { timeout: 60000 }, async t => {
  const resultUrl = 'https://example.com/result.png';
  const bundle = await build({
    stdin: { contents: `import {createRoot} from 'react-dom/client';
      import App from './apps/creative-image/App';
      createRoot(document.getElementById('root')).render(<App />);`, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'test-host', setup(plugin) {
      plugin.onResolve({ filter: /^(@kernel\/browser|@webos\/runtime-sdk\/client)$/ }, args =>
        ({ path: args.path, namespace: 'test-host' }));
      plugin.onLoad({ filter: /.*/, namespace: 'test-host' }, args => ({ loader: 'js', contents:
        args.path === '@kernel/browser' ? `export const browserPermissions = { requestOrigins: async () => true };` :
        `export const openImageResult = async url => { globalThis.openedResult = url; };
        export const taskClient = () => ({ subscribe: () => () => {}, send: async command => {
          if (command.type === 'start') (globalThis.submitted ??= []).push(command);
          return command.type === 'read' ? { jobs: [{ id: 'result', settings: { imagePrompt: '测试成品' },
            stage: 'done', images: [${JSON.stringify(resultUrl)}] }] } : { ok: true };
        } });` }));
    } }],
  });
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(bundle.outputFiles[0].contents); }
    else { res.setHeader('content-type', 'text/html'); res.end(req.url === '/app'
      ? '<meta charset="utf-8"><div id="root"></div><script src="/app.js"></script>'
      : '<iframe title="uNAS" sandbox="allow-scripts" src="/app" style="width:900px;height:700px"></iframe>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE,
    headless: process.env.CREATIVE_HEADED !== '1' });
  t.after(() => browser.close());
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => {
    (globalThis.chrome ??= {}).downloads = { download: async options => { globalThis.downloadOptions = options; return 1; } };
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const frame = page.frameLocator('iframe');
  await frame.getByLabel('粘贴参考图').waitFor();
  const png = await readFile(new URL('../../apps/creative-image/icon.png', import.meta.url));
  await frame.getByLabel('模式').selectOption('image_to_image');
  await frame.locator('input[type=file]').setInputFiles({ name: 'local.png', mimeType: 'image/png', buffer: png });
  await frame.getByAltText('参考图').waitFor();
  await frame.getByLabel('提示词').fill('本地图片测试');
  await frame.getByRole('checkbox').check();
  await frame.getByRole('button', { name: '生成图片' }).click();
  const app = page.frames().find(item => item.url().endsWith('/app'));
  await frame.getByRole('button', { name: '下载', exact: true }).click();
  assert.deepEqual(await app.evaluate(() => globalThis.downloadOptions),
    { url: resultUrl, conflictAction: 'uniquify', saveAs: false });
  await frame.getByRole('button', { name: '打开成品 1' }).click();
  assert.equal(await app.evaluate(() => globalThis.openedResult), resultUrl);
  await app.waitForFunction(() => globalThis.submitted?.length === 1);
  await page.evaluate(async bytes => {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(bytes)], { type: 'image/png' }) })]);
  }, [...png]);
  await frame.getByLabel('粘贴参考图').focus();
  await page.keyboard.press('Control+v');
  await frame.getByAltText('参考图').waitFor();
  await frame.getByLabel('提示词').fill('系统粘贴测试');
  await frame.getByRole('checkbox').check();
  await frame.getByRole('button', { name: '生成图片' }).click();
  await app.waitForFunction(() => globalThis.submitted?.length === 2);
  const commands = await app.evaluate(() => globalThis.submitted);
  for (const command of commands) {
    assert.equal(command.settings.mode, 'image_to_image');
    assert.equal(command.references.length, 1);
    assert.equal(command.references[0].type, 'image/png');
    assert.ok(Buffer.from(command.references[0].base64, 'base64').length > 0);
  }
  assert.deepEqual(Buffer.from(commands[0].references[0].base64, 'base64'), png);
  // Chromium 可重新编码 PNG；比较解码后的像素。
  const samePixels = await page.evaluate(async ({ first, second }) => {
    async function pixels(base64) {
      const image = new Image(); image.src = 'data:image/png;base64,' + base64; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0); return canvas.toDataURL();
    }
    return await pixels(first) === await pixels(second);
  }, { first: png.toString('base64'), second: commands[1].references[0].base64 });
  assert.equal(samePixels, true);
  for (const command of commands) {
    const reference = command.references[0];
    const bytes = Buffer.from(reference.base64, 'base64');
    const operations = [];
    const request = async (operation, payload) => {
      operations.push(operation);
      if (operation === 'upload-init') return { code: 0, data: { uploadId: 'upload-1' } };
      if (operation === 'upload-chunk') {
        assert.deepEqual(Buffer.from(await payload.get('chunkContent').arrayBuffer()), bytes);
        return { code: 0, data: {} };
      }
      if (operation === 'upload-complete') return { code: 0, data: { url: 'https://example.com/ref.png' } };
      if (operation === 'submit') {
        assert.deepEqual(payload.inputs.refImages.value, ['https://example.com/ref.png']);
        return { code: 0, data: { id: 'task-1' } };
      }
      return { code: 0, data: { status: 3, outputs: [{ type: 'image', value: 'https://example.com/result.png' }] } };
    };
    const signal = new AbortController().signal;
    const url = await uploadReference(new File([bytes], reference.name, { type: reference.type }), request, signal, async () => {});
    const id = await submitImage({ ...command.settings, refImages: [url] }, request, signal, async () => {}, async () => {});
    assert.equal((await readImageTask(id, request, signal)).state, 'success');
    assert.deepEqual(operations, ['upload-init', 'upload-chunk', 'upload-complete', 'submit', 'status']);
  }
});
