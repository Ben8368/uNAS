import assert from 'node:assert/strict';
import { historyRecords } from '../../apps/auto-oai/src/history.ts';
import test from 'node:test';
import { createLocationController } from '../../apps/auto-oai/src/controller.ts';
import { reconnectChat } from '../../drivers/doubao/service.ts';
import { defaults, emptyJob, migrateLegacy } from '../../apps/auto-oai/src/state.ts';
import { readLocationDefinition } from '../../apps/auto-oai/src/definition.ts';
import { exportCSV } from '../../apps/auto-oai/src/workflow-data.ts';
import { SiteAdapterError } from '../../packages/driver-sdk/page.ts';
import { generationDriver } from '../../apps/auto-oai/src/drivers.ts';

const selection = { source: 'xhs-adapter', filter: 'doubao-adapter', extra: '' };
const generation = { driver: 'tec-creative', settings: {
  model: 'gpt-image-2', aspectRatio: '1:1', imageCount: '1', imagePrompt: '生成' } };
const origin = 'https://www.doubao.com';
test('只读历史只导出完成的结果，不传播队列、授权或会话信息', () => {
  const job = { id: 'task1', place: '杭州', token: 'private', aiUrl: 'private', application: { version: '1.1.0' },
    results: [{ index: 1, result: '匹配', confidence: '高', reason: '测试' }] };
  assert.deepEqual(historyRecords(['uncertain', 'pending', 'running', 'review', 'done'].map(status => ({ ...job, status }))),
    [{ id: 'location-check', version: '1.1.0', recordId: 'task1', result: '杭州\n图片 1 · 匹配 · 高 · 测试' }]);
});

test('网络适配只使用固定接口，旧队列中的选择器配置不影响任务执行', async () => {
  const legacy = { ...defaults, card: '.custom', editor: '.custom', delay: 15, timeout: 300 };
  const store = stored({ ...migrateLegacy(), settings: legacy });
  const found = [];
  const services = fixture({
    findCovers: async (query, settings, _signal, adapter) => {
      found.push([query, settings?.delay, adapter.id]);
      return Array.from({ length: 5 }, () => ({}));
    },
  });
  const controller = createLocationController(store, async () => {}, services);
  await controller.command({ type: 'add', places: ['杭州西湖'] });
  await controller.command({ type: 'start', consent: false, selection: { source: 'xhs-adapter', extra: '' } });
  await controller.kick();
  assert.deepEqual(found, [['杭州西湖', legacy.delay, 'xhs-adapter']]);
});

test('上传待核对任务只能单独重置，不能批量重试或重置已发送任务', async () => {
  const jobs = ['review', 'review', 'uncertain'].map((status, i) => ({ ...emptyJob(String(i), '地点' + i), status, token: '保留' }));
  const store = stored({ ...migrateLegacy(), jobs });
  const controller = createLocationController(store, async () => {}, fixture());
  await controller.command({ type: 'retry' });
  assert.deepEqual((await store.load()).jobs, jobs);
  await controller.command({ type: 'reset-upload', id: '0' });
  await controller.command({ type: 'reset-upload', id: '2' });
  const queue = await store.load();
  assert.equal(queue.active, null);
  assert.deepEqual(queue.jobs, [emptyJob('0', '地点0'), jobs[1], jobs[2]]);
});
const chat = { tabId: 4, documentId: 'original-document', url: `${origin}/chat/` };
const receipt = { address: origin + '/chat/fixture', complete: true };
const core = { coreVersion: '1.0.0', wasmHash: 'f'.repeat(64) };
const results = Array.from({ length: 5 }, (_, index) => ({ index: index + 1, result: '匹配', confidence: '高', reason: '保留的视觉依据' }));
const definition = {
  schemaVersion: 1,
  view: { title: '地点核验', placesLabel: '地点', consent: '确认授权', startLabel: '开始核验', resultsLabel: '结果' },
  workflow: {
    start: ['find-covers', 'read-images', 'open-chat', 'build-prompt', 'prepare-chat', 'submit', 'collect-reply'],
    recover: 'collect-reply', stableReplyReads: 3,
  },
};
const artifact = { entry: { id: 'location-check', version: '1.0.0', manifestSha256: 'a'.repeat(64) } };

test('a signed workflow must preserve send prerequisites and read-only recovery', () => {
  const serialize = source => readLocationDefinition(JSON.stringify(source));
  assert.deepEqual(serialize(definition), definition);
  for (const workflow of [
    { recover: 'submit' },
    { start: ['submit', 'read-images', 'open-chat', 'build-prompt', 'prepare-chat', 'find-covers', 'collect-reply'] },
    { start: ['find-covers', 'read-images', 'open-chat', 'build-prompt', 'prepare-chat', 'submit', 'submit'] },
    { stableReplyReads: 1 },
  ]) {
    assert.throws(() => serialize({ ...definition, workflow: { ...definition.workflow, ...workflow } }));
  }
});

function stored(initial, beforeSave = () => {}) {
  let queue = structuredClone(initial);
  return {
    load: async () => structuredClone(queue),
    save: async next => { beforeSave(next); queue = structuredClone(next); },
  };
}

function fixture(overrides = {}) {
  const adapterArtifacts = {
    'xhs-adapter': { entry: { id: 'xhs-adapter', version: '1.0.0', manifestSha256: 'b'.repeat(64) } },
    'doubao-adapter': { entry: { id: 'doubao-adapter', version: '1.0.0', manifestSha256: 'c'.repeat(64) } },
  };
  return {
    getLocationWorkflow: async (pinned = artifact) => ({ artifact: pinned, definition, dependencies: Object.keys(adapterArtifacts) }),
    getSiteAdapter: async ({ id }, pinned = adapterArtifacts[id]) => ({
      artifact: pinned, adapter: { id, origin: id === 'xhs-adapter' ? 'https://www.xiaohongshu.com' : origin },
    }),
    requireSitePermissions: async () => {},
    assertCoreReady: async expected => { assert.ok(!expected || expected.wasmHash === core.wasmHash); return core; },
    findCovers: async () => Array.from({ length: 5 }, () => ({})),
    resolveSearchDriver: async () => undefined,
    readImage: async () => ({}),
    openChat: async () => ({ chat, release: async () => {}, stopTracking: () => {} }),
    getCorePrompt: async (_place, token, expected) => { assert.deepEqual(expected, core); return token; },
    prepareChat: async () => {},
    sendChat: async () => receipt,
    reconnectChat: async () => chat,
    readChat: async (_chat, _settings, _adapter, token) => ({ text: `${token}\nEND_${token}`, url: `${origin}/chat/fixture` }),
    parseCoreReply: async (_text, _token, expected) => { assert.deepEqual(expected, core); return results; },
    ...overrides,
  };
}

test('migration retains settings, original tokens and exportable history and flags possible sends', () => {
  const old = { jobs: [
    { ...emptyJob('done', '旧结果'), status: 'done', results },
    { ...emptyJob('sent', '旧发送'), status: 'running', phase: 'sending', token: 'LC01234567890123456789', aiUrl: `${origin}/chat/legacy` },
    { ...emptyJob('upload', '旧上传'), status: 'running', phase: '上传5张图片' },
    emptyJob('pending', '旧队列'),
  ], config: { delay: 15, composer: '.legacy' } };
  const before = structuredClone(old);
  const queue = migrateLegacy(old);
  assert.deepEqual(old, before);
  assert.deepEqual(queue.jobs.map(job => job.status), ['done', 'uncertain', 'review', 'pending']);
  assert.equal(queue.jobs[1].token, old.jobs[1].token);
  assert.equal(queue.jobs[1].aiUrl, old.jobs[1].aiUrl);
  assert.equal(queue.settings.delay, 15);
  assert.equal(queue.settings.composer, '.legacy');
  assert.match(exportCSV(queue.jobs), /保留的视觉依据/);
});

test('恢复只重用仍绑定原聊天文档的标签页，绑定失效后按原会话地址重新打开', async t => {
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  const address = `${origin}/chat/12345678901234567`;
  const signal = new AbortController().signal;
  const legacy = { ...emptyJob('one', '旧地点'), chat: { ...chat, url: address }, aiUrl: address, token: 'LC01234567890123456789' };

  globalThis.chrome = {
    tabs: {
      async create() { assert.fail('原标签页仍绑定原会话时不得重新打开'); },
      async get(id) { return { id, status: 'complete', url: address, active: false, pinned: false }; },
    },
    scripting: { async executeScript() {
      return [{ frameId: 0, documentId: chat.documentId, result: address }];
    } },
  };
  assert.deepEqual(await reconnectChat(legacy, signal, defaults), { tabId: chat.tabId, documentId: chat.documentId, url: address });

  const opened = [];
  globalThis.chrome = {
    tabs: {
      async create(options) { opened.push(options); return { id: 9 }; },
      async get(id) { return { id, status: 'complete', url: id === 9 ? address : `${origin}/chat/other`, active: false, pinned: false }; },
    },
    scripting: { async executeScript({ target }) {
      return target.tabId === 9
        ? [{ frameId: 0, documentId: 'doc-new', result: address }]
        : [{ frameId: 0, documentId: 'doc-other', result: `${origin}/chat/other` }];
    } },
  };
  assert.deepEqual(await reconnectChat(legacy, signal, defaults), { tabId: 9, documentId: 'doc-new', url: address });
  assert.deepEqual(opened, [{ url: address, active: false }]);

  await assert.rejects(reconnectChat({ ...emptyJob('two', '缺少地址'), aiUrl: origin + '/chat/' }, signal, defaults), /没有可核对的会话地址/);
});

test('completed results do not exhaust the location queue, but retry and recovery jobs still use capacity', async () => {
  const completed = Array.from({ length: 500 }, (_, index) => ({
    ...emptyJob(`done-${index}`, `已完成地点 ${index}`), status: 'done', results,
  }));
  const needsAttention = ['failed', 'review', 'uncertain'].map(status => ({
    ...emptyJob(status, status), status,
  }));
  const store = stored({ ...migrateLegacy(), jobs: [...completed, ...needsAttention] });
  const controller = createLocationController(store, async () => {}, fixture());
  const places = Array.from({ length: 497 }, (_, index) => `新地点 ${index}`);
  const added = await controller.command({ type: 'add', places: [...places, ' 已完成地点 0 ', places[0]] });
  assert.deepEqual(added.jobs.slice(0, 500), completed);
  assert.deepEqual(added.jobs.slice(500, 503), needsAttention);
  assert.deepEqual(added.jobs.slice(503).map(job => job.place), places);
  assert.match(exportCSV(added.jobs), /保留的视觉依据/);

  const reopened = createLocationController(store, async () => {}, fixture());
  assert.deepEqual(await reopened.command({ type: 'add', places: [places[0]] }), added);
  await assert.rejects(reopened.command({ type: 'add', places: ['超出上限的地点'] }), /未结任务最多 500 个地点/);
  assert.deepEqual(await reopened.command({ type: 'read' }), added);
});

test('选择器失效时暂停队列并保存适配版本和事件', async () => {
  const store = stored(migrateLegacy());
  const services = fixture({
    prepareChat: async () => { throw new SiteAdapterError('doubao-adapter', '未发现支持多图的豆包上传控件。'); },
    sendChat: async () => { assert.fail('选择器失效后不得发送'); },
  });
  const controller = createLocationController(store, async () => {}, services);
  await controller.command({ type: 'add', places: ['测试地点', '后续地点'] });
  await controller.command({ type: 'start', consent: true, selection });
  await controller.kick();
  const { jobs, active, events } = await store.load();
  assert.equal(active, null);
  assert.deepEqual(jobs.map(job => job.status), ['review', 'pending']);
  assert.equal(jobs[0].adapterIssue, 'doubao-adapter');
  assert.equal(jobs[0].siteApplications.find(app => app.id === 'doubao-adapter').version, '1.0.0');
  assert.equal(events.at(-1).adapterIssue, 'doubao-adapter');
});

test('只选择物料来源时保留 Core 授权，不调用 AI', async () => {
  const store = stored(migrateLegacy());
  const found = [];
  const services = fixture({
    findCovers: async (query, _settings, _signal, adapter) => {
      found.push([query, adapter.id]);
      return Array.from({ length: 5 }, () => ({}));
    },
    getCorePrompt: async () => assert.fail('未启用 AI 筛选时不生成提示词'),
    requireSitePermissions: async origins => assert.ok(origins.every(url => !url.includes('doubao'))),
    openChat: async () => assert.fail('未启用 AI 筛选时不打开聊天页面'),
    prepareChat: async () => assert.fail('未启用 AI 筛选时不上传图片'),
    sendChat: async () => assert.fail('未启用 AI 筛选时不发送内容'),
  });
  const controller = createLocationController(store, async () => {}, services);
  await controller.command({ type: 'add', places: ['杭州西湖'] });
  await controller.command({ type: 'start', consent: false, selection: { source: 'xhs-adapter', extra: '夜景' } });
  await controller.kick();
  const [job] = (await store.load()).jobs;
  assert.deepEqual(found, [['杭州西湖 夜景', 'xhs-adapter']]);
  assert.equal(job.status, 'done');
  assert.equal(job.sources.length, 5);
  assert.deepEqual(job.results, []);
  assert.deepEqual(job.core, core);
  assert.deepEqual(job.siteApplications.map(app => app.id), ['xhs-adapter']);
  assert.deepEqual(job.selection, { source: 'xhs-adapter', extra: '夜景' });
});

test('a single background run finishes without a workspace and persists intent before either site effect', async () => {
  const store = stored(migrateLegacy());
  const checkpoints = [];
  const services = fixture({
    prepareChat: async () => { checkpoints.push((await store.load()).jobs[0].phase); },
    sendChat: async () => { checkpoints.push((await store.load()).jobs[0].phase); return receipt; },
    openChat: async () => ({
      chat,
      release: async address => {
        const [job] = (await store.load()).jobs;
        checkpoints.push([job.status, address]);
      },
      stopTracking: () => {},
    }),
  });
  const controller = createLocationController(store, async () => {}, services);
  await controller.command({ type: 'add', places: ['测试地点', '测试地点'] });
  const starts = await Promise.allSettled([1, 2].map(() => controller.command({ type: 'start', consent: true, selection })));
  assert.equal(starts.filter(result => result.status === 'fulfilled').length, 1);
  // The requesting window has no ongoing connection to the executor.
  await controller.kick();
  assert.deepEqual(checkpoints, ['uploading', 'sending', ['done', `${origin}/chat/fixture`]]);
  const reopened = createLocationController(store, async () => {}, services);
  const { jobs, active } = await reopened.command({ type: 'read' });
  assert.equal(active, null);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].results, results);
  assert.equal(jobs[0].aiUrl, `${origin}/chat/fixture`);
  assert.deepEqual(jobs[0].application, artifact.entry);
  assert.deepEqual((await store.load()).appArtifacts, []);
});

test('a recreated worker reads a known reply and holds an ambiguous send for explicit read-only recovery', async () => {
  for (const phase of ['reply', 'sending']) {
    const job = { ...emptyJob('one', '待恢复地点'), status: 'running', phase, chat, core, token: 'LC01234567890123456789', replyUntil: Date.now() + 60_000 };
    const store = stored({ ...migrateLegacy(), jobs: [job], active: { id: 'interrupted' } });
    const services = fixture({
      prepareChat: async () => assert.fail('recovery uploaded again'),
      sendChat: async () => assert.fail('recovery sent again'),
    });
    const restarted = createLocationController(store, async () => {}, services);
    await restarted.kick();
    if (phase === 'sending') {
      assert.equal((await store.load()).jobs[0].status, 'uncertain');
      await restarted.command({ type: 'retry' });
      assert.equal((await store.load()).jobs[0].status, 'uncertain');
      await restarted.command({ type: 'recover', id: job.id });
      await restarted.kick();
    }
    assert.deepEqual((await store.load()).jobs[0].results, results);
    assert.equal((await store.load()).jobs[0].status, 'done');
  }
});

test('recovery preserves a job when the original application package is missing or fails authorization', async () => {
  for (const retained of [false, true]) {
    const original = { ...emptyJob('one', '待恢复地点'), status: 'uncertain', phase: 'reply', chat, core,
      token: 'LC01234567890123456789', application: artifact.entry };
    const store = stored({ ...migrateLegacy(), jobs: [original], appArtifacts: retained ? [artifact] : [] });
    const services = fixture({
      getLocationWorkflow: async pinned => {
        assert.deepEqual(pinned, artifact);
        throw new Error('应用已撤销。');
      },
      reconnectChat: async () => assert.fail('recovery opened a site without the original authorized package'),
      sendChat: async () => assert.fail('recovery sent again'),
    });
    const controller = createLocationController(store, async () => {}, services);
    await controller.command({ type: 'recover', id: original.id });
    await controller.kick();
    const queue = await store.load();
    assert.equal(queue.active, null);
    assert.equal(queue.jobs[0].status, 'uncertain');
    assert.deepEqual(queue.jobs[0].application, original.application);
    assert.deepEqual(queue.appArtifacts, retained ? [artifact] : []);
    assert.match(queue.jobs[0].error, retained ? /已撤销/ : /缺少原任务的签名应用包/);
  }
});

test('a failed send checkpoint blocks the click and a lost click response blocks retry', async () => {
  for (const cannotPersist of [true, false]) {
    const job = emptyJob('one', '异常任务');
    const store = stored({ ...migrateLegacy(), jobs: [job] }, next => {
      if (cannotPersist && next.jobs[0].phase === 'sending') throw new Error('写入失败');
    });
    let clicks = 0;
    const services = fixture({ sendChat: async () => { clicks++; throw new Error('发送后响应丢失'); } });
    const controller = createLocationController(store, async () => {}, services);
    await controller.command({ type: 'start', consent: true, selection });
    await controller.kick();
    await controller.command({ type: 'retry' });
    assert.equal((await store.load()).jobs[0].status, cannotPersist ? 'review' : 'uncertain');
    assert.equal(clicks, cannotPersist ? 0 : 1);
  }
});

test('pausing during upload leaves a review checkpoint and cannot reach send', async () => {
  let failPause = true;
  const store = stored({ ...migrateLegacy(), jobs: [emptyJob('one', '暂停地点')] }, next => {
    if (failPause && !next.active) throw new Error('暂停写入失败');
  });
  let finishUpload;
  const uploadFinished = new Promise(resolve => { finishUpload = resolve; });
  let markUploading;
  const uploading = new Promise(resolve => { markUploading = resolve; });
  let uploadSignal;
  let sends = 0;
  const services = fixture({
    prepareChat: async (_chat, _settings, _adapter, _files, _prompt, _token, signal) => {
      uploadSignal = signal;
      markUploading();
      await uploadFinished;
    },
    sendChat: async () => { sends++; },
  });
  const controller = createLocationController(store, async () => {}, services);
  await controller.command({ type: 'start', consent: true, selection });
  await uploading;
  await assert.rejects(controller.command({ type: 'pause' }), { code: 'STORAGE_WRITE_FAILED', message: /暂停写入失败/ });
  assert.equal(uploadSignal.aborted, false);
  assert.equal((await store.load()).jobs[0].status, 'running');
  failPause = false;
  await controller.command({ type: 'pause' });
  assert.equal((await store.load()).jobs[0].status, 'review');
  assert.equal(uploadSignal.aborted, true);
  finishUpload();
  await controller.kick();
  const { jobs, active, events } = await store.load();
  assert.equal(active, null);
  assert.equal(jobs[0].status, 'review');
  assert.equal(jobs[0].phase, 'uploading');
  assert.equal(jobs[0].errorCode, 'TASK_PAUSED');
  assert.deepEqual(events.at(-1), {
    at: events.at(-1).at, jobId: jobs[0].id, phase: 'uploading', status: 'review', errorCode: 'TASK_PAUSED',
  });
  assert.equal(sends, 0);
});

test('a second completion does not replace an unsaved result from another job', async () => {
  const jobs = ['one', 'two'].map(id => ({
    ...emptyJob(id, id), status: 'uncertain', phase: 'reply', chat, core,
    token: id === 'one' ? 'LC01234567890123456789' : 'LC98765432109876543210',
  }));
  let diskError = true;
  const store = stored({ ...migrateLegacy(), jobs }, next => {
    if (diskError && next.jobs[0].status === 'done') throw new Error('结果写入失败');
  });
  const controller = createLocationController(store, async () => {}, fixture());
  for (const job of jobs) {
    await controller.command({ type: 'recover', id: job.id });
    await controller.kick();
  }
  const before = await store.load();
  assert.deepEqual(before.jobs.map(job => job.status), ['uncertain', 'done']);
  const buffered = await controller.command({ type: 'read' });
  assert.equal(buffered.jobs[0].status, 'historical');
  assert.deepEqual(buffered.jobs[0].results, results);
  diskError = false;
  await controller.command({ type: 'read' });
  assert.deepEqual((await store.load()).jobs.map(job => job.results), [results, results]);
});

test('有签名驱动依赖的任务缺失原包时禁止回退到旧适配器或重发', async () => {
  for (const siteApplications of [undefined, [], [{ id: 'xhs-adapter' }]]) {
    const job = { ...emptyJob('one', '待恢复'), status: 'uncertain', phase: 'reply', chat, core,
      token: 'LC01234567890123456789', application: artifact.entry, siteApplications };
    const store = stored({ ...migrateLegacy(), jobs: [job], appArtifacts: [artifact] });
    const controller = createLocationController(store, async () => {}, fixture({
      reconnectChat: async () => assert.fail('不得回退到旧适配器'),
      sendChat: async () => assert.fail('不得重新发送'),
    }));
    await controller.command({ type: 'recover', id: job.id });
    await controller.kick();
    const [saved] = (await store.load()).jobs;
    assert.equal(saved.status, 'uncertain');
    assert.match(saved.error, /原任务固定/);
  }
});

test('未选择来源时无法启动新任务，待办队列保持原状', async () => {
  const job = emptyJob('one', '待核验');
  const store = stored({ ...migrateLegacy(), jobs: [job] });
  const controller = createLocationController(store, async () => {}, fixture({
    getLocationWorkflow: async () => ({ artifact, definition, dependencies: [] }),
    getSiteAdapter: async () => assert.fail('不能打开驱动'),
  }));
  await assert.rejects(controller.command({ type: 'start', consent: true }), /物料来源/);
  assert.deepEqual((await store.load()).jobs, [job]);
  assert.equal((await store.load()).active, null);
});

test('直发已确认会话但流中断，保留地址并仅按原任务恢复', async () => {
  const store = stored(migrateLegacy());
  let sends = 0;
  const address = origin + '/chat/12345678901234567';
  const service = fixture({
    sendChat: async () => { sends++; return { address, complete: false }; },
    reconnectChat: async job => {
      assert.equal(job.aiUrl, address);
      return { ...chat, url: address };
    },
    readChat: async (_, settings, adapter, token, url) => ({ text: token + '\nEND_' + token, url }),
  });
  const controller = createLocationController(store, async () => {}, service);
  await controller.command({ type: 'add', places: ['测试地点'] });
  await controller.command({ type: 'start', consent: true, selection });
  await controller.kick();
  const [job] = (await store.load()).jobs;
  assert.equal(job.aiUrl, address);
  assert.equal(job.status, 'uncertain');
  await controller.command({ type: 'recover', id: job.id });
  await controller.kick();
  assert.equal((await store.load()).jobs[0].status, 'done');
  assert.equal(sends, 1);
});

test('暂停后保存原生图提交回执，旧版清理队列后仍可只读查询', { timeout: 5000 }, async t => {
  const generator = generationDriver(generation.driver).service;
  const driverArtifact = { entry: { id: generation.driver, version: '1.0.0', manifestSha256: 'd'.repeat(64) } };
  const store = stored({ ...migrateLegacy(), jobs: [emptyJob('one', '地点')] });
  let inFlight;
  let returnReceipt;
  const submitting = new Promise(resolve => { inFlight = resolve; });
  const receiptReady = new Promise(resolve => { returnReceipt = resolve; });
  t.mock.method(generator, 'readAccount', async () => '42');
  const upload = t.mock.method(generator, 'uploadReference', async (_file, _signal, checkpoint, account) => {
    assert.equal(account, '42');
    await checkpoint();
    return 'https://example.com/reference.png';
  });
  const submit = t.mock.method(generator, 'submitImage', async (_settings, signal, before, saveId, account) => {
    assert.equal(account, '42');
    await before();
    inFlight();
    await receiptReady;
    assert.equal(signal.aborted, true);
    await saveId('original-task');
  });
  const query = t.mock.method(generator, 'readImageTask', async (id, _signal, account) => {
    assert.equal(account, '42');
    assert.equal(id, 'original-task');
    return { state: 'success', images: ['https://example.com/result.png'] };
  });
  const base = fixture();
  const controller = createLocationController(store, async () => {}, {
    ...base,
    getSiteAdapter: (driver, pinned) => base.getSiteAdapter(driver, pinned ?? (driver.id === generation.driver ? driverArtifact : undefined)),
    readImage: async () => ({ name: 'test.png', type: 'image/png', base64: 'AA==' }),
  });
  await controller.command({ type: 'start', consent: true, selection: { source: selection.source, extra: '', generation } });
  await submitting;
  await controller.command({ type: 'pause' });
  returnReceipt();
  await controller.kick();
  const paused = await store.load();
  assert.equal(paused.active, null);
  assert.equal(paused.jobs[0].status, 'generation-review');
  assert.equal(paused.jobs[0].generations[0].remoteId, 'original-task');
  assert.equal(query.mock.callCount(), 0);
  await store.save({ ...paused, appArtifacts: [] });
  await controller.command({ type: 'recover-generation', id: 'one' });
  await controller.kick();
  const recovered = await store.load();
  assert.equal(recovered.jobs[0].generations[0].stage, 'done');
  assert.equal(query.mock.callCount(), 1);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(upload.mock.callCount(), 1);
});

test('全部成品已保存时，恢复只补写完成状态并重试暂存结果', async () => {
  const job = { ...emptyJob('one', '地点'), status: 'generation-review', phase: 'generation-complete',
    generations: [{ index: 1, stage: 'done', images: ['https://example.com/result.png'] }] };
  let fail = true;
  const store = stored({ ...migrateLegacy(), jobs: [job] }, next => {
    if (fail && next.jobs[0].status === 'done') throw new Error('写入失败');
  });
  const controller = createLocationController(store, async () => {}, fixture({
    getLocationWorkflow: async () => assert.fail('无需加载驱动'),
  }));
  await controller.command({ type: 'recover-generation', id: job.id });
  await controller.kick();
  assert.equal((await store.load()).jobs[0].status, 'generation-review');
  fail = false;
  await controller.command({ type: 'read' });
  const [saved] = (await store.load()).jobs;
  assert.equal(saved.status, 'done');
  assert.deepEqual(saved.generations, job.generations);
});

test('原会话恢复只保存鉴定结果，即使原任务选择了生图', async () => {
  const job = { ...emptyJob('one', '地点'), status: 'uncertain', phase: 'reply', chat, core,
    token: 'LC01234567890123456789', selection: { ...selection, generation } };
  const vision = { entry: { id: 'doubao-adapter', version: '1.0.0', manifestSha256: 'c'.repeat(64) } };
  job.siteApplications = [vision.entry];
  const store = stored({ ...migrateLegacy(), jobs: [job], appArtifacts: [vision] });
  const controller = createLocationController(store, async () => {}, fixture({
    readImage: async () => assert.fail('读取回复不进入生图'),
  }));
  await controller.command({ type: 'recover', id: job.id });
  await controller.kick();
  const [saved] = (await store.load()).jobs;
  assert.equal(saved.status, 'done');
  assert.deepEqual(saved.results, results);
  assert.equal(saved.generations, undefined);
});
