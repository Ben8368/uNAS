import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageClipboard } from '../../packages/driver-sdk/image-clipboard.ts';
import { uploadReference, submitImage, readImageTask } from '../../drivers/tec-creative/client.ts';
import { generateImages, generationInputs, imageHash, recoverGenerations } from '../../apps/auto-oai/src/generation.ts';
import { imageNetworkRequest } from '../../kernel/hal/image-network.ts';

const settings = { mode: 'text_to_image', model: 'gpt-image-2', imagePrompt: '蓝色圆形',
  aspectRatio: '1:1', imageCount: '1', refImages: [] };
const signal = new AbortController().signal;

test('生图网络在同一网站客户端核对账号，状态调用参数可序列化', async t => {
  const page = 'https://example.com/tool';
  const paths = [];
  let account = 42;
  const fixtureClient = {
    async get(path) {
      paths.push(path);
      return path === '/profile' ? { code: 0, data: { id: account, nickname: '不传出页面' } } : { code: 0 };
    },
    async post(path) { paths.push(path); return { code: 0 }; },
  };
  const install = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  };
  const moduleUrl = 'data:text/javascript,' + encodeURIComponent('export const client = globalThis.fixtureImageClient');
  install('fixtureImageClient', fixtureClient);
  install('location', { href: page, origin: 'null' });
  install('performance', { getEntriesByType: () => [{ name: moduleUrl }] });
  install('chrome', {
    tabs: { create: async () => ({ id: 1 }), get: async () => ({ status: 'complete', url: page }), remove: async () => {} },
    scripting: { executeScript: async ({ args, func }) => {
      assert.ok(args.every(value => value !== undefined));
      if (args[2] === 'status') assert.equal(args[3], null);
      return [{ frameId: 0, result: await func(...JSON.parse(JSON.stringify(args))) }];
    } },
  });
  const config = { page, modulePattern: '^text/javascript', clientExport: 'client', clientBasePath: '/api',
    routes: { profile: '/api/profile', status: '/api/task', 'upload-complete': '/api/upload/complete' } };
  assert.deepEqual(await imageNetworkRequest(config, 'profile', null), { code: 0, data: { id: '42' } });
  await imageNetworkRequest(config, 'status', { id: 'original' }, '42');
  account = 43;
  await assert.rejects(imageNetworkRequest(config, 'upload-complete', { uploadId: 'upload' }, '42'), /账号已切换/);
  await assert.rejects(imageNetworkRequest(config, 'status', { id: 'original' }, '42'), /账号已切换/);
  assert.deepEqual(paths, ['/profile', '/profile', '/task?id=original', '/profile', '/profile']);
});

test('应用编排可选择全部来源图片或只选择鉴定通过的图片', () => {
  const job = { sources: [{}, {}, {}], results: [
    { index: 1, result: '匹配', confidence: '高' },
    { index: 2, result: '不匹配', confidence: '高' },
    { index: 3, result: '匹配', confidence: '中' },
  ], selection: { filter: 'vision', generation: { driver: 'generator', inputs: 'matched-high' } } };
  assert.deepEqual(generationInputs(job), [0]);
  assert.deepEqual(generationInputs({ ...job, selection: { generation: { driver: 'generator', inputs: 'all' } } }), [0, 1, 2]);
  assert.throws(() => generationInputs({ ...job, selection: { generation: { driver: 'generator', inputs: 'matched-high' } } }), /鉴定结果/);
});

async function generationFixture() {
  const image = { name: 'image_1.png', type: 'image/png', base64: Buffer.from('reference').toString('base64') };
  const artifact = { entry: { id: 'fixture' } };
  const workflow = { artifact };
  const job = { sources: [{}, {}], results: [], core: { wasmHash: 'hash' }, generationAccount: '42',
    selection: { source: 'xhs-adapter', generation: { driver: 'tec-creative', inputs: 'all', settings: {
      model: 'gpt-image-2', imagePrompt: '生成', aspectRatio: '1:1', imageCount: '1' } } } };
  job.imageHashes = [await imageHash(image), await imageHash(image)];
  const events = [];
  const save = async patch => { Object.assign(job, structuredClone(patch)); events.push(['save', structuredClone(patch)]); };
  const saveReceipt = async (index, submissionId, remoteId) => {
    const generation = job.generations.find(item => item.index === index);
    assert.equal(generation.submissionId, submissionId);
    assert.equal(generation.stage, 'submitting');
    Object.assign(generation, { stage: 'waiting', remoteId });
  };
  const services = { getLocationWorkflow: async () => {}, getSiteAdapter: async () => {},
    requireSitePermissions: async () => {}, assertCoreReady: async () => {}, readImage: async () => image };
  const driver = { id: 'tec-creative', service: { origins: ['https://example.com/*'],
    uploadReference: async (_file, _signal, checkpoint) => { await checkpoint(); events.push(['upload']); return 'https://example.com/ref.png'; },
    submitImage: async (_settings, _signal, before, saveId) => { await before(); events.push(['submit']); await saveId('task-1'); },
    readImageTask: async id => { events.push(['read', id]); return { state: 'success', images: ['https://example.com/result.png'] }; } } };
  return { image, artifact, workflow, job, events, save, saveReceipt, services, driver };
}

test('批量生图先保存提交意图并逐张交付成品', async () => {
  const f = await generationFixture();
  await generateImages(f.job, [0, 1], f.save, signal, f.services, f.workflow, f.driver, f.artifact, f.saveReceipt,
    [f.image, f.image], f.artifact);
  assert.equal(f.job.status, 'done');
  assert.deepEqual(f.job.generations.map(g => g.stage), ['done', 'done']);
  assert.equal(f.events.filter(([kind]) => kind === 'submit').length, 2);
  for (const [i, [kind]] of f.events.entries()) if (kind === 'submit')
    assert.equal(f.events[i - 1][1].phase, 'generation-submitting');
});

test('图片变化或授权撤销时停止；提交异常后恢复只查询已确认编号', async () => {
  for (const failure of ['hash', 'authorization', 'submit']) {
    const f = await generationFixture();
    if (failure === 'hash') f.job.imageHashes[0] = '0'.repeat(64);
    if (failure === 'authorization') f.services.assertCoreReady = async () => { throw Error('授权撤销'); };
    if (failure === 'submit') f.driver.service.submitImage = async (_settings, _signal, before) => {
      await before(); f.events.push(['submit']); throw Error('响应丢失');
    };
    await assert.rejects(generateImages(f.job, [0], f.save, signal, f.services, f.workflow, f.driver,
      f.artifact, f.saveReceipt, [f.image], f.artifact));
    assert.equal(f.events.filter(([kind]) => kind === 'submit').length, failure === 'submit' ? 1 : 0);
    if (failure === 'submit') {
      assert.equal(f.job.generations[0].stage, 'submitting');
      await assert.rejects(recoverGenerations(f.job, f.save, signal, f.services, f.workflow, f.driver, f.artifact), /编号/);
      f.job.generations = [{ index: 1, stage: 'waiting', remoteId: 'known' }, { index: 2, stage: 'planned' }];
      await recoverGenerations(f.job, f.save, signal, f.services, f.workflow, f.driver, f.artifact);
      assert.deepEqual(f.events.filter(([kind]) => kind === 'read'), [['read', 'known']]);
      assert.equal(f.job.status, 'generation-review');
      assert.equal(f.events.filter(([kind]) => kind === 'submit').length, 1);
    }
  }
});

test('没有合格参考图时保留空生图记录并结束任务', async () => {
  const f = await generationFixture();
  await generateImages(f.job, [], f.save, signal, f.services, f.workflow, f.driver, f.artifact, f.saveReceipt);
  assert.equal(f.job.status, 'done');
  assert.deepEqual(f.job.generations, []);
  assert.deepEqual(f.events.map(([kind]) => kind), ['save', 'save', 'save']);
});

function transport() {
  const calls = [];
  const request = async (operation, payload) => {
    calls.push({ operation, payload });
    if (operation === 'upload-init') return { code: 0, data: { uploadId: 'upload-1' } };
    if (operation === 'upload-chunk') return { code: 0, data: {} };
    if (operation === 'upload-complete') return { code: 0, data: { url: 'https://example.com/reference.png' } };
    if (operation === 'submit') return { code: 0, data: { id: 'task-1' } };
    if (operation === 'status') return { code: 0, data: { status: 3, outputs: [{ type: 'image', value: 'https://example.com/result.png' }] } };
    throw Error('未知操作');
  };
  return { calls, request };
}

test('文生图提交一次并按编号读取成品', async () => {
  const { calls, request } = transport();
  const checkpoints = [];
  const id = await submitImage(settings, request, signal, async () => { checkpoints.push('提交前'); },
    async value => { checkpoints.push(value); });
  assert.equal(id, 'task-1');
  assert.deepEqual(checkpoints, ['提交前', 'task-1']);
  assert.deepEqual(await readImageTask(id, request, signal), { state: 'success', images: ['https://example.com/result.png'] });
  assert.deepEqual(calls.map(c => c.operation), ['submit', 'status']);
  assert.equal(calls[0].payload.inputs.refImages, undefined);
});

for (const source of ['本地文件', '剪贴板']) {
  test(`图生图：${source}经过分片上传并提交参考图`, async () => {
    const bytes = Uint8Array.from({ length: 1048580 }, (_, i) => i % 251);
    let file = new File([bytes], 'reference.png', { type: 'image/png' });
    if (source === '剪贴板') {
      const clipboard = new ImageClipboard(signal);
      clipboard.copy({ name: file.name, type: file.type, base64: Buffer.from(bytes).toString('base64') });
      file = await clipboard.paste(1, async ([image]) => new File([Buffer.from(image.base64, 'base64')], image.name, { type: image.type }));
      await assert.rejects(clipboard.paste(1, assert.fail), /数量/);
    }
    const { calls, request } = transport();
    let checkpoints = 0;
    const url = await uploadReference(file, request, signal, async () => { checkpoints++; });
    await submitImage({ ...settings, mode: 'image_to_image', refImages: [url] }, request, signal, async () => {}, async () => {});
    assert.equal(checkpoints, 1);
    assert.deepEqual(calls.map(c => c.operation), ['upload-init', 'upload-chunk', 'upload-chunk', 'upload-complete', 'submit']);
    const chunks = calls.filter(c => c.operation === 'upload-chunk').map(c => c.payload.get('chunkContent'));
    assert.deepEqual(Buffer.from(await new Blob(chunks).arrayBuffer()), Buffer.from(bytes));
    assert.deepEqual(calls.at(-1).payload.inputs.refImages.value, [url]);
  });
}
