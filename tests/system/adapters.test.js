import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import test from 'node:test';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';

async function page(t, url, html) {
  const dom = new JSDOM(html, {url, runScripts: 'outside-only'});
  t.after(() => dom.window.close());
  const {window} = dom;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; },
  });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({width: 150, height: 150});
  for (const image of window.document.images) {
    Object.defineProperties(image, {
      complete: {value: true}, naturalWidth: {value: 150}, naturalHeight: {value: 150},
    });
  }
  return dom;
}

const bundle = await build({
  entryPoints: ['drivers/xhs/xhs.ts', 'drivers/doubao/doubao.ts'],
  platform: 'browser', format: 'cjs', target: 'chrome120', bundle: true, write: false,
  outdir: 'dist/test-adapters',
});
const adapters = new Map(bundle.outputFiles.map(file => {
  const module = {exports: {}};
  new Script(file.text).runInNewContext({module});
  return Object.entries(module.exports)[0];
}));

function injected(dom, name) {
  // Chrome serializes only the injected function. Its bundle scope is unavailable.
  return new Script(`(${adapters.get(name).toString()})`).runInContext(dom.getInternalVMContext());
}

test('injected Xiaohongshu adapter reads five distinct covers and stops for verification', async t => {
  const cards = Array.from({length: 6}, (_, index) =>
    `<section><a class="cover" href="/explore/${index}"><img src="https://a.xhscdn.com/${index}"></a></section>`);
  const dom = await page(t, 'https://www.xiaohongshu.com/search_result?keyword=Shanghai', cards.join(''));
  const readSearch = injected(dom, 'readSearch');
  assert.equal(readSearch('Shanghai', 'section', 'img').images.length, 5);
  assert.equal(readSearch('Shanghai', '.outdated-card', 'img').cards, 0);
  assert.equal(readSearch('Shanghai', 'section', '.outdated-cover').missingCover, true);
  assert.match(readSearch('Tokyo', 'section', 'img').error, /搜索词已改变/);
  const dialog = dom.window.document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.textContent = '请完成验证码';
  dom.window.document.body.append(dialog);
  assert.match(readSearch('Shanghai', 'section', 'img').error, /安全验证/);
});

test('豆包页面适配通过受限操作读取状态并交接图片', async () => {
  const { doubaoPage } = await import('../../drivers/doubao/doubao.ts');
  const calls = [];
  const call = async (op, input) => {
    calls.push(op);
    if (op === 'read-url') return { result: 'https://www.doubao.com/chat/' };
    if (op === 'read') return { result: { url: 'https://www.doubao.com/chat/', guards: [[], []],
      body: '', draft: '', count: 0, busy: false } };
    assert.equal(op, 'paste');
    assert.equal(input.files.length, 5);
    return { result: { ok: true } };
  };
  const result = await doubaoPage.operation(call, 'paste', {}, { files: Array.from({ length: 5 }, () => ({})) });
  assert.equal(result.result.triggered, true);
  assert.deepEqual(calls, ['read-url', 'read', 'paste']);
});
