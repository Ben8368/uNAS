import test from 'node:test';
import { copyKernelFixture } from './copy-kernel-fixture.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';
import { createHash, sign, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const repo = 'https://ben8368.github.io/uNAS/releases/download/';
const branch = 'https://ben8368.github.io/uNAS/';
const wasmPath = 'core/target/wasm32-unknown-unknown/release/webos.wasm';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

const endpoint = 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes';
const productionOrigin = 'https://tec-creative.tec-do.cn';
const resultUrl = productionOrigin + '/test-result.webp';
const place = "St. John's";
const blockedPlace = '北京 夜景';
const notes = Array.from({ length: 5 }, (_, index) => ({
  id: String(index).padStart(24, '0'), model_type: 'note',
  note_card: { type: 'normal', display_title: '测试笔记' + index, cover: { url_default: 'https://img.xhscdn.com/' + index + '.webp' } },
}));
const searchPage = `<meta charset="utf-8"><body>
<script>
  // Chrome 实站会在搜索文档内去掉路径末尾的斜杠，补充结果类型并移除片段。
  history.replaceState(null, '', '/search_result' + location.search + '&type=51');
  const keyword = new URL(location.href).searchParams.get('keyword');
  const search = page => fetch(new Request('${endpoint}', { method: 'POST', body: JSON.stringify({ keyword, page }) }));
  (async () => {
    await search(2);
    const { data } = await (await search(1)).json();
    for (const { id } of data.items.reverse()) {
      const links = Number(id) === 1 ? '<a href="/explore/' + id + '"><img>图文</a>' :
        '<a href="/explore/' + id + '"></a><a class="cover" href="/search_result/' + id + '?source=test"><img>图文</a>';
      document.body.insertAdjacentHTML('beforeend', '<section class="note-item">' + links + '</section>');
    }
  })();
</script>`;

const chatPage = `<meta charset="utf-8"><title>chat</title><script>
  window._ROUTER_DATA = { loaderData: { chat_layout: { chat_layout: {
    aid: 497858, pc_version: '3.51.1',
    accountInfo: { data: { user_id: '123456789' } },
    launchCore: { web_id: '7721620665224840730' },
    actionBarBriefList: { request: { bot_id: '7338286299411103781' } }
  } } } };
  localStorage.setItem('__tea_cache_tokens_497858', JSON.stringify({ web_id: '7722676459299325449', user_unique_id: '7722676459299325449' }));
  document.cookie = 's_v_web_id=verify_fixture_fp; path=/';
  document.cookie = 'flow_user_country=SG; path=/';
</script>`;

test('Chromium 引导、应用中心、离线启动及双槽恢复', { timeout: 180000 }, async (t) => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { compileSystem, createSystemPatch, signSystem } = await import(pathToFileURL(join(root, 'scripts/system/build-system.mjs')));
  const { buildAppDistribution } = await import(pathToFileURL(join(root, 'scripts/system/build-app-distribution.mjs')));
  const { buildDriverDistribution } = await import(pathToFileURL(join(root, 'scripts/system/build-driver-distribution.mjs')));
  const key = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const system = key(),
    app = key();
  const { createPublicKey } = await import('node:crypto');
  const pub = (key) => createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  const temp = await mkdtemp(join(tmpdir(), 'webkernel-boot-'));
  let context;
  t.after(async () => {
    await context?.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 4 });
  });
  const assets = new Map(),
    privateKey = key(),
    releasedAt = new Date(Date.now() - 5000).toISOString();
  // Real signed runtime and build lease, with no external network or production keys.
  const wasm = await readFile(join(root, wasmPath));
  const cargo = await readFile(join(root, 'core/Cargo.toml'), 'utf8');
  const coreVersion = cargo.match(/^version\s*=\s*"([\d.]+)"/m)[1];
  const corePath = repo + 'v' + coreVersion + '/';
  const wasmHash = hash(wasm);
  const { artifactName, version } = await json(new URL('../../kernel/package.json', import.meta.url));
  const nextVersion = value => value.replace(/\d+$/, patch => String(Number(patch) + 1));
  const nextExtensionVersion = nextVersion(version);
  const { version: osVersion } = await json(new URL('../../system/package.json', import.meta.url));
  const recoveryVersion = nextVersion(nextVersion(osVersion));
  const wasmManifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      abiVersion: 1,
      coreVersion,
      tagName: 'v' + coreVersion,
      minimumExtensionVersion: version,
      publishedAt: releasedAt,
      wasm: { url: corePath + 'core.wasm', size: wasm.length, sha256: wasmHash },
    }),
  );
  assets.set(corePath + 'core.wasm', wasm);
  assets.set(corePath + 'runtime-manifest.json', wasmManifest);
  assets.set(corePath + 'runtime-manifest.sig', sign('RSA-SHA256', wasmManifest, privateKey).toString('base64'));
  assets.set(
    branch + 'runtime-config.json',
    JSON.stringify({
      schemaVersion: 2,
      enabled: true,
      minimumExtensionVersion: version,
      minimumCoreVersion: coreVersion,
      latestCoreVersion: coreVersion,
      releaseWindows: { [version]: releasedAt, [nextExtensionVersion]: releasedAt },
      releaseBuildIds: { [version]: 'github-release-42', [nextExtensionVersion]: 'github-release-43' },
      revokedBuildIds: [],
    }),
  );

  const driver = key();
  const { tag: driverTag } = await buildDriverDistribution({ key: driver, output: temp, sequence: 1 });
  assets.set(branch + 'registry/drivers.json', await readFile(join(temp, 'drivers.json')));
  assets.set(repo + driverTag + '/driver.json', await readFile(join(temp, driverTag, 'driver.json')));
  const payload = await compileSystem({ driverKey: pub(driver) });
  const images = [
    signSystem(payload, system, { version: osVersion, sequence: 1, kernelApi: 2 }),
    signSystem({ ...payload, desktop: 'throw Error("test failure")' }, system, { version: nextVersion(osVersion), sequence: 2, kernelApi: 2 }),
  ];
  const patch = createSystemPatch(images[0].pat, images[1].pat, createPublicKey(system));
  assert.ok(patch);
  const packages = await buildAppDistribution({ key: app, output: temp, sequence: 1 });
  // 为合成站点预留路由接管时间，所有外部 DNS 已禁用。
  const entries = ['background-entry.ts', 'boot/workspace.ts'].map(path => join(temp, 'kernel', path));
  const signer = key();
  const event = join(temp, 'release.json');
  await writeFile(
    event,
    JSON.stringify({
      action: 'published',
      release: { id: 42, draft: false, prerelease: false, tag_name: 'v' + version, published_at: releasedAt },
    }),
  );
  await copyKernelFixture(temp);
  for (const entry of entries) await writeFile(
    entry,
    (await readFile(entry, 'utf8')) +
      `\nconst createTab = chrome.tabs.create.bind(chrome.tabs);
chrome.tabs.create = async options => {
  if (!options.url?.startsWith('https://www.') && !options.url?.startsWith('${productionOrigin}/')) return createTab(options);
  const tab = await createTab({ ...options, url: 'about:blank' });
  await new Promise(resolve => setTimeout(resolve, 500));
  return chrome.tabs.update(tab.id, { url: options.url });
};\n`,
  );
  execFileSync(process.execPath, ['scripts/kernel/build-kernel.mjs', '--release'], {
    cwd: temp,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: 'release',
      GITHUB_EVENT_PATH: event,
      GITHUB_SHA: 'a'.repeat(40),
      BUILD_SIGNING_PRIVATE_KEY_B64: Buffer.from(signer.export({ format: 'pem', type: 'pkcs8' })).toString(
        'base64',
      ),
      CORE_RUNTIME_PUBLIC_KEY_B64: pub(privateKey),
      CHROME_EXTENSION_PUBLIC_KEY_B64: pub(key()),
      SYSTEM_PUBLIC_KEY_B64: pub(system),
      CORE_APP_PUBLIC_KEY_B64: pub(app),
    },
  });
  const dir = join(temp, 'dist', artifactName);
  const manifest = await json(join(dir, 'manifest.json'));
  manifest.host_permissions.push(...payload.modules.flatMap((m) => m.origins || []));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const readerDir = join(temp, 'diagnostic-reader');
  await mkdir(readerDir);
  const readerKey = pub(key());
  const readerId = hash(Buffer.from(readerKey, 'base64')).slice(0, 32).replace(/./g, digit =>
    String.fromCharCode(97 + Number.parseInt(digit, 16)));
  await writeFile(join(readerDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: '诊断测试', version: '1.0',
    key: readerKey, background: { service_worker: 'reader.js' } }));
  await writeFile(join(readerDir, 'read.html'), '<meta charset="utf-8">诊断测试');
  await writeFile(join(readerDir, 'reader.js'), `chrome.runtime.onMessage.addListener(({ target, options }, sender, respond) => {
    chrome.runtime.sendMessage(target, { type: 'unas.logs.read.v1', ...options }).then(respond, error => respond({ error: error.message }));
    return true;
  });`);
  const photo = await readFile(join(root, 'system/resources/static/wallpaper.webp'));
  context = await chromium.launchPersistentContext(join(temp, 'profile'), {
    headless: true,
    downloadsPath: join(temp, 'downloads'),
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + [dir, readerDir].join(','),
      '--load-extension=' + [dir, readerDir].join(','),
    ],
    viewport: process.env.BOOT_PREVIEW ? { width: 1280, height: 900 } : { width: 1024, height: 720 },
  });
  const isKernel = worker => worker.url().endsWith('/background.js');
  const sw = context.serviceWorkers().find(isKernel) || await context.waitForEvent('serviceworker', isKernel);
  const url = sw.url().replace('background.js', 'workspace.html');
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 300));
  });
  let offline = false,
    latest = 0,
    downloads = 0,
    patchDownloads = 0;
  const sent = [];
  const production = [];
  const referenceUrl = productionOrigin + '/test-reference.jpg';
  const productionId = 'fixture-production-1';
  const conversationId = '12345678901234567';
  let uploadCount = 0;
  let replyBody = '';
  await context.route('https://**/*', async (route) => {
    const url = route.request().url();
    const name = new URL(url).pathname;
    if (offline) return route.abort();
    if (assets.has(url)) return route.fulfill({ body: assets.get(url) });
    if (url === endpoint) {
      const request = route.request().postDataJSON();
      assert.ok([place, blockedPlace].includes(request.keyword));
      if (request.keyword === blockedPlace && request.page === 1) return route.fulfill({ status: 429,
        json: { code: 1, success: false }, headers: { 'access-control-allow-origin': '*' } });
      return route.fulfill({ json: { code: 0, success: true, data: { items: request.page === 1 ? notes : [] } },
        headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.startsWith('https://img.xhscdn.com/'))
      return route.fulfill({ body: photo, contentType: 'image/webp' });
    if (url.startsWith('https://www.xiaohongshu.com/explore/' + notes[0].id) || url.startsWith('https://www.xiaohongshu.com/search_result/' + notes[0].id))
      return route.fulfill({ body: '<meta charset="utf-8"><p>测试笔记</p>', contentType: 'text/html' });
    if (url.startsWith('https://www.xiaohongshu.com/'))
      return route.fulfill({ body: searchPage, contentType: 'text/html' });
    if (url === 'https://www.doubao.com/alice/resource/prepare_upload' && route.request().method() === 'POST') {
      assert.deepEqual(route.request().postDataJSON(), { tenant_id: '5', scene_id: '5', resource_type: 2 });
      return route.fulfill({ json: { code: 0, data: { service_id: 'svc-fixture', upload_auth_token: {
        access_key: 'fixture-ak', secret_key: 'fixture-sk', session_token: 'fixture-sts', current_time: new Date().toISOString(),
      } } } });
    }
    if (name === '/top/v1' && url.startsWith('https://www.doubao.com/')) {
      const params = new URL(url).searchParams;
      const headers = route.request().headers();
      assert.equal(headers['x-amz-security-token'], 'fixture-sts');
      assert.match(headers['x-amz-date'] ?? '', /^\d{8}T\d{6}Z$/);
      assert.match(headers.authorization ?? '', /^AWS4-HMAC-SHA256 Credential=fixture-ak\/\d{8}\/cn-north-1\/imagex\/aws4_request, SignedHeaders=/);
      if (params.get('Action') === 'ApplyImageUpload') {
        assert.equal(params.get('ServiceId'), 'svc-fixture');
        assert.ok(Number(params.get('FileSize')) > 0 && Number(params.get('FileSize')) < 3 * 1024 * 1024);
        assert.ok(['.jpg', '.webp'].includes(params.get('FileExtension')));
        assert.equal(route.request().method(), 'GET');
        const index = uploadCount++;
        return route.fulfill({ json: { ResponseMetadata: {}, Result: { UploadAddress: {
          StoreInfos: [{ StoreUri: 'obj-' + index + '.jpg', Auth: 'tos-auth-' + index }],
          UploadHosts: ['tos.example.test'], SessionKey: 'sk-' + index,
        } } } });
      }
      assert.equal(params.get('Action'), 'CommitImageUpload');
      assert.equal(params.get('s'), null);
      assert.equal(route.request().method(), 'POST');
      assert.match(headers['x-amz-content-sha256'] ?? '', /^[a-f0-9]{64}$/);
      const sessionKey = route.request().postDataJSON().SessionKey;
      const index = Number(sessionKey.split('-')[1]);
      return route.fulfill({ json: { Result: { Results: [{ Uri: 'raw-' + index, UriStatus: 2000 }],
        PluginResult: [{ ImageUri: 'upload-' + index + '.jpg' }] } } });
    }
    if (url.startsWith('https://tos.example.test/upload/v1/')) {
      const bytes = route.request().postDataBuffer();
      const checksum = crc32(bytes).toString(16).padStart(8, '0');
      assert.equal(route.request().headers()['content-crc32'], checksum);
      assert.equal(route.request().headers()['x-storage-u'], '123456789');
      return route.fulfill({ json: { code: 2000, data: { crc32: checksum } } });
    }
    if (name === '/im/conversation/batch_get' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      assert.equal(body.cmd, 1111);
      assert.deepEqual(body.uplink_body.batch_get_conv_info_uplink_body.conversation_id, [conversationId]);
      const messages = replyBody ? [{ message_id: 'm1', user_type: 2, create_time: String(Date.now()),
        content_blocks_v2: [{ block_type: 10000, content: { text_block: { text: replyBody } } }] }] : [];
      return route.fulfill({ json: { status_code: 0, downlink_body: { batch_get_conv_info_downlink_body: {
        conversation_info_list: [{ conversation_id: conversationId, messages }],
      } } } });
    }
    if (url.startsWith('https://www.doubao.com/') && name === '/chat/completion') {
      const query = new URL(url).searchParams;
      assert.equal(query.get('aid'), '497858');
      assert.equal(query.get('real_aid'), '497858');
      assert.equal(query.get('device_id'), '7721620665224840730');
      assert.equal(query.get('pc_version'), '3.51.1');
      assert.equal(query.get('doubao_pc_version'), '3.51.1');
      assert.equal(query.get('fp'), 'verify_fixture_fp');
      assert.equal(query.get('region'), 'SG');
      assert.equal(query.get('sys_region'), 'SG');
      assert.equal(query.get('tea_uuid'), '7722676459299325449');
      assert.equal(query.get('web_id'), '7722676459299325449');
      assert.equal(query.get('version_code'), '20800');
      assert.match(query.get('web_tab_id') ?? '', /^[a-f0-9-]{36}$/);
      assert.ok(query.get('tz_name'));
      assert.equal(query.get('os'), { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform]);
      const posted = route.request().postDataJSON();
      assert.equal(posted.client_meta.bot_id, '7338286299411103781');
      assert.equal('last_message_index' in posted.client_meta, false);
      assert.equal(posted.option.agent_mode, 1);
      assert.equal(posted.option.need_deep_think, 10001);
      assert.equal(posted.option.conversation_init_ext.model_item_key, 'seed-2-2-preview');
      const { messages, option } = posted;
      const [files, prompt] = messages[0].content_block;
      const attachments = files.content.attachment_block.attachments;
      assert.equal(attachments.length, 5);
      assert.ok(attachments.every(item => item.type === 1 && item.image?.uri && ['jpg', 'png', 'jpeg'].includes(item.image?.image_ori?.format)));
      const token = prompt.content.text_block.text.match(/LC[a-zA-Z0-9]{20}/)[0];
      assert.match(option.unique_key, /^[a-f0-9-]{36}$/);
      sent.push({ token, attachments });
      const ack = JSON.stringify({ ack_client_meta: { conversation_id: conversationId } });
      return route.fulfill({ contentType: 'text/event-stream',
        body: 'event: SSE_ACK\ndata: ' + ack + '\n\nevent: SSE_REPLY_END\ndata: {"end_type":1}\n\nevent: SSE_REPLY_END\ndata: {"end_type":2}\n\n' });
    }
    if (url.startsWith('https://www.doubao.com/'))
      return route.fulfill({ body: chatPage, contentType: 'text/html' });
    if (url.startsWith(productionOrigin + '/')) {
      const request = route.request();
      const reply = data => route.fulfill({ json: { code: 0, data } });
      if (name === '/tool') return route.fulfill({ contentType: 'text/html',
        body: '<script type="module" src="/assets/main-fixture.js"></script>' });
      if (name === '/assets/main-fixture.js') return route.fulfill({ contentType: 'text/javascript', body: `
        const read = response => response.json();
        export const i = {
          get: path => fetch('/api' + path).then(read),
          post: (path, data) => fetch('/api' + path, { method: 'POST', body: data instanceof FormData ? data : JSON.stringify(data) }).then(read),
        };` });
      if (name === '/api/profile') return reply({ id: 'fixture-account' });
      if (name === '/api/chunk_upload/init') {
        production.push(['upload-init', request.postDataJSON().fileName]);
        return reply({ uploadId: 'fixture-upload' });
      }
      if (name === '/api/chunk_upload/upload') {
        production.push(['upload-chunk']);
        return reply({});
      }
      if (name === '/api/chunk_upload/complete') {
        production.push(['upload-complete']);
        return reply({ url: referenceUrl });
      }
      if (name === '/api/ai/workflow/task' && request.method() === 'POST') {
        production.push(['submit', request.postDataJSON().inputs.refImages.value]);
        return reply({ id: productionId });
      }
      if (name === '/api/ai/workflow/task' && request.method() === 'GET') {
        production.push(['status', new URL(url).searchParams.get('id')]);
        return reply({ status: 3, outputs: [{ type: 'image', value: resultUrl }] });
      }
      if (url === resultUrl) return route.fulfill({ body: photo, contentType: 'image/webp' });
    }
    if (name.endsWith('channel.json')) return route.fulfill({ body: images[latest].channel });
    if (latest === 1 && name.endsWith('/' + patch.name)) {
      patchDownloads++;
      return route.fulfill({ body: patch.bytes });
    }
    if (name.endsWith('.pat')) {
      downloads++;
      return route.fulfill({ body: images[latest].pat });
    }
    if (name.endsWith('/catalog.json')) return route.fulfill({ body: await readFile(join(temp, 'catalog.json')) });
    const item = packages.find((p) => name.includes('/' + p.tag + '/'));
    if (item) return route.fulfill({ body: await readFile(join(temp, item.tag, name.split('/').pop())) });
    return route.abort();
  });
  await t.test('XHR 在读取正文前检查大小，停止后清除观察状态', async () => {
    const probe = await context.newPage();
    try {
      const origin = 'https://search-fixture.test';
      const api = origin + '/api';
      const key = '00000000-0000-0000-0000-000000000000';
      const hash = new URLSearchParams({ 'unas-search': key, endpoint: api });
      await probe.addInitScript({ path: join(dir, 'search-response.js') });
      await probe.route(origin + '/search?*', route => route.fulfill({ body: '搜索页' }));
      for (const [size, cancel, status, reads] of [[8, false, 200, 1], [2 * 1024 * 1024 + 1, false, 0, 0], [8, true, null, 0]]) {
        await probe.route(api, route => route.fulfill({ contentType: 'application/json', body: ' '.repeat(size - 2) + '{}' }), { times: 1 });
        await probe.goto(`${origin}/search?keyword=test&case=${size}-${cancel}#${hash}`);
        const result = await probe.evaluate(async ({ api, key, cancel }) => {
          const slot = Symbol.for(key);
          const xhr = new XMLHttpRequest();
          const getHeader = xhr.getResponseHeader.bind(xhr);
          xhr.getResponseHeader = name => name === 'content-length' ? null : getHeader(name);
          const getText = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText').get;
          let reads = 0;
          Object.defineProperty(xhr, 'responseText', { get() { reads++; return getText.call(xhr); } });
          xhr.open('POST', api);
          xhr.send('keyword=test&page=1');
          const done = new Promise(resolve => { xhr.onloadend = resolve; });
          if (cancel) window[slot].cancel();
          await done;
          return { status: window[slot]?.status ?? null, reads, siteStatus: xhr.status };
        }, { api, key, cancel });
        assert.deepEqual(result, { status, reads, siteStatus: 200 });
      }
    } finally {
      await probe.close();
    }
  });
  await page.goto(url + '#demo');
  if (process.env.BOOT_PREVIEW) await page.screenshot({ path: join(process.env.BOOT_PREVIEW, 'boot.png') });
  await page.getByText('模拟系统安装').click();
  await page.getByText('8%').waitFor();
  await page.getByText('重新演示').click();
  assert.equal(await page.locator('progress').getAttribute('value'), '0');
  const frame = page.frameLocator('iframe[title="uNAS"]');
  async function ready() {
    try {
      await frame.locator('.mt-desktop').waitFor({ timeout: 22000 });
    } catch (err) {
      console.log(await page.locator('main').textContent());
      throw err;
    }
    if (process.env.BOOT_PREVIEW) await page.screenshot({ path: join(process.env.BOOT_PREVIEW, 'desktop.png') });
  }
  await page.goto('about:blank');
  await page.goto(url);
  await ready();
  page.setDefaultTimeout(6000);
  const reader = await context.newPage();
  await reader.goto(`chrome-extension://${readerId}/read.html`);
  const readLogs = (options = {}) => reader.evaluate(({ target, options }) =>
    chrome.runtime.sendMessage({ target, options }), { target: new URL(url).hostname, options });
  assert.deepEqual(await readLogs(), { ok: false, error: 'not-authorized' });
  await page.bringToFront();
  await frame.locator('#desktop-system-logs').click();
  const logs = frame.getByRole('region', { name: '日志', exact: true });
  await logs.getByText('暂无日志', { exact: true }).waitFor();
  await logs.getByRole('button', { name: '更多' }).click();
  await logs.getByRole('button', { name: '扩展连接' }).click();
  await logs.getByLabel('获准读取日志的扩展 ID').fill(readerId);
  await logs.getByRole('button', { name: '保存授权' }).click();
  await logs.getByRole('button', { name: '撤销授权' }).waitFor();
  await logs.getByRole('button', { name: '关闭', exact: true }).click();
  assert.deepEqual(await readLogs(), { ok: true, entries: [] });
  await logs.getByRole('button', { name: '关闭日志' }).click();
  await frame.locator('.icon-grid button').first().click();
  for (const name of ['小红书', '豆包', 'Tec Creative 生图', 'AutoOAI', '安全中心']) {
    await frame.getByLabel('安装' + name, { exact: true }).click();
    await frame.getByRole('button', { name: /^(授权并安装|确认安装)$/ }).click();
    await frame.getByLabel('安装' + name, { exact: true }).waitFor({ state: 'detached' });
  }
  assert.equal(await frame.locator('.signed-app-card').filter({ hasText: /^日志/ }).count(), 0);
  await frame
    .locator('.signed-app-card')
    .filter({ hasText: '安全中心' })
    .getByText('运行', { exact: true })
    .click();
  await frame.locator('.signed-app-result').getByText(/CPU/).first().waitFor();
  await frame
    .locator('.signed-app-card')
    .filter({ hasText: 'AutoOAI' })
    .getByText('打开', { exact: true })
    .click();
  const appWindow = frame.locator('.auto-oai-app');
  const placeInput = appWindow.getByLabel(/或粘贴地点/);
  const addPlaces = appWindow.getByRole('button', { name: '加入队列' });
  const preview = appWindow.getByRole('status', { name: '地点清单预检' });
  await placeInput.fill('St.\n\n' + '长'.repeat(301));
  await preview.getByText(/超过 300 字 1 个/).waitFor();
  assert.ok(await addPlaces.isDisabled());
  await appWindow.getByLabel('任务清单文件').setInputFiles({
    name: '清单.csv', mimeType: 'text/csv', buffer: Buffer.from('地点\nSt.\nSt.'),
  });
  await preview.getByText(/重复 2 个/).waitFor();
  assert.equal(await appWindow.locator('.materials-queue li').count(), 0);
  await placeInput.fill(' St. ');
  await preview.getByText(/可用地点 1 个/).waitFor();
  await appWindow.getByLabel('附加要求').fill("John's");
  await addPlaces.click();
  await appWindow.getByLabel('物料来源').selectOption('xhs-adapter');
  await sw.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    const stalled = new Promise(resolve => {
      globalThis.releaseDiagnosticWrite = () => {
        chrome.storage.local.set = set;
        resolve();
      };
    });
    chrome.storage.local.set = async values => {
      if (Object.hasOwn(values, 'webkernel:diagnostics:v1')) {
        globalThis.diagnosticWriteWaiting = true;
        await stalled;
      }
      return set(values);
    };
  });
  try {
    await appWindow.getByText('收集物料').click();
    await appWindow.locator('summary').filter({ hasText: 'St. · 完成' }).waitFor({ timeout: 15000 }).catch(async error => {
      await appWindow.locator('summary').filter({ hasText: 'St. · 失败' }).click({ timeout: 1500 }).catch(() => {});
      throw new Error(await appWindow.innerText(), { cause: error });
    });
    assert.ok(await sw.evaluate(() => globalThis.diagnosticWriteWaiting));
    assert.ok(!context.pages().some(tab => tab.url().startsWith('https://www.xiaohongshu.com/')));
  } finally {
    await sw.evaluate(() => globalThis.releaseDiagnosticWrite());
  }
  await frame.getByRole('button', { name: '显示桌面' }).click();
  await frame.locator('#desktop-system-logs').click();
  await logs.getByText('已匹配五张图文封面', { exact: false }).waitFor();
  const moduleFilter = logs.getByLabel('模块', { exact: true });
  await moduleFilter.selectOption('xhs-adapter');
  assert.equal(await moduleFilter.inputValue(), 'xhs-adapter');
  const levelFilter = logs.getByLabel('等级', { exact: true });
  await levelFilter.selectOption('warning');
  await logs.getByText('暂无符合条件的日志').waitFor();
  await levelFilter.selectOption('all');
  assert.equal(await logs.locator('tbody tr').count(), 3);
  if (process.env.BOOT_PREVIEW) await page.screenshot({ path: join(process.env.BOOT_PREVIEW, 'logs.png') });
  const first = await readLogs({ limit: 2 });
  assert.deepEqual(first.entries.map(entry => entry.event), ['search-started', 'search-response']);
  assert.equal(first.entries[1].status, 200);
  const next = await readLogs({ after: first.entries[1].sequence });
  assert.deepEqual(next.entries.map(entry => entry.event), ['search-completed']);
  assert.ok(!JSON.stringify(first).includes(place));
  await logs.getByRole('button', { name: '更多' }).click();
  const exported = page.waitForEvent('download');
  await logs.getByRole('button', { name: '导出 CSV' }).click();
  const csv = await exported;
  assert.equal(csv.suggestedFilename(), 'unas-logs.csv');
  assert.match(await readFile(await csv.path(), 'utf8'), /已匹配五张图文封面/);
  await csv.delete();
  await sw.evaluate(async () => {
    const key = 'webkernel:diagnostics:v1';
    const { [key]: { sequence } } = await chrome.storage.local.get(key);
    const entries = Array.from({ length: 300 }, (_, index) => ({
      sequence: sequence + index + 1,
      module: 'location-check',
      event: 'task-failed',
      level: 'error',
      at: Date.now(),
    }));
    await chrome.storage.local.set({ [key]: { sequence: entries.at(-1).sequence, entries } });
  });
  await logs.getByRole('button', { name: '刷新日志' }).click();
  await logs.getByText('暂无符合条件的日志').waitFor();
  assert.equal(await moduleFilter.inputValue(), 'xhs-adapter');
  await moduleFilter.selectOption('all');
  await logs.getByText('共 300 项').waitFor();
  const earlierDownloads = await sw.evaluate(async () => (await chrome.downloads.search({})).length);
  await logs.getByRole('button', { name: '清空' }).click();
  await logs.getByRole('button', { name: '确认清空' }).click();
  await logs.getByText('暂无日志', { exact: true }).waitFor();
  assert.deepEqual(await readLogs(), { ok: true, entries: [] });
  const recovery = await context.newPage();
  await recovery.goto(url + '#recovery');
  await recovery.getByText('当前获准扩展 ' + readerId, { exact: true }).waitFor();
  await page.bringToFront();
  await logs.getByRole('button', { name: '更多' }).click();
  await logs.getByRole('button', { name: '扩展连接' }).click();
  await logs.getByRole('button', { name: '撤销授权' }).click();
  await logs.getByRole('button', { name: '关闭', exact: true }).and(logs.locator('button:enabled')).waitFor();
  await logs.locator('button:disabled').filter({ hasText: '撤销授权' }).waitFor();
  assert.deepEqual(await readLogs(), { ok: false, error: 'not-authorized' });
  await logs.getByLabel('获准读取日志的扩展 ID').fill(readerId);
  await logs.getByRole('button', { name: '保存授权' }).click();
  await logs.locator('button:enabled').filter({ hasText: '撤销授权' }).waitFor();
  await recovery.bringToFront();
  const recoveryRevoke = recovery.getByRole('button', { name: '撤销日志扩展授权' });
  await recoveryRevoke.click();
  await recovery.getByText(/授权已更改，请核对后重试/).waitFor();
  assert.deepEqual(await readLogs(), { ok: true, entries: [] });
  await recoveryRevoke.click();
  await recovery.getByText('已撤销日志扩展授权', { exact: true }).waitFor();
  assert.deepEqual(await readLogs(), { ok: false, error: 'not-authorized' });
  await recovery.close();
  await page.bringToFront();
  await logs.getByRole('button', { name: '关闭日志' }).click();
  await frame.getByRole('button', { name: '切换到AutoOAI', exact: true }).click();
  await reader.close();
  await placeInput.fill('St.');
  await preview.getByText(/队列中已有 1 个/).waitFor();
  assert.ok(await addPlaces.isDisabled());
  assert.equal(sent.length, 0);
  assert.ok(!context.pages().some(page => page.url().startsWith('https://www.doubao.com/')));
  await appWindow.getByLabel('附加要求').fill('');
  await frame.getByLabel(/或粘贴地点/).fill(place);
  await addPlaces.click();
  await frame.locator('summary').filter({ hasText: place + ' · 待处理' }).waitFor();
  await frame.getByLabel('AI 筛选').selectOption('doubao-adapter');
  await frame.getByLabel('图片生成').selectOption('tec-creative');
  assert.equal(await frame.getByLabel('输入图片').inputValue(), 'matched-high');
  await frame.getByRole('checkbox').check();
  await frame.getByText('开始批量生产').click();
  const productionPanel = appWindow.locator('.production-panel');
  try {
    await productionPanel.getByText(place + ' · 运行中').waitFor();
    const isDoubaoPage = (page) => {
      try { return new URL(page.url()).origin === 'https://www.doubao.com'; }
      catch { return false; }
    };
    for (let i = 0; i < 120 && !context.pages().some(isDoubaoPage); i++)
      await page.waitForTimeout(120);
    assert.ok(context.pages().some(isDoubaoPage), '必须打开合成会话');
    const address = 'https://www.doubao.com/chat/' + conversationId;
    for (let i = 0; i < 160 && !context.pages().some(p => p.url() === address); i++) await page.waitForTimeout(120);
    const chat = context.pages().find(p => p.url() === address);
    assert.ok(chat, '直发后必须按服务端会话地址读取回复');
    await chat.waitForLoadState();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].attachments.map(item => item.image.uri), [0, 1, 2, 3, 4].map(i => 'upload-' + i + '.jpg'));
    await productionPanel.getByText('正在核验封面').waitFor();
    assert.equal(production.length, 0);
    assert.equal(await sw.evaluate(async () => (await chrome.downloads.search({})).length), earlierDownloads);
    // 关闭桌面后，独立的后台应继续读取并持久化结果。
    await page.goto('about:blank');
    const images = Array.from({ length: 5 }, (_, i) => ({ index: i + 1, result: '匹配', confidence: i === 2 ? '高' : '中', reason: '合成核验依据' }));
    replyBody = JSON.stringify({ task: sent[0].token, images }) + '\nEND_' + sent[0].token;
    await page.waitForTimeout(4800);
    await page.goto(url);
    await ready();
    await frame.locator('#desktop-location-check').click();
    const completed = frame.locator('summary').filter({ hasText: place + ' · 完成' });
    await completed.waitFor({ timeout: 25000 });
    await completed.press('Enter');
    assert.equal(await frame.getByText('打开笔记', { exact: true }).count(), 10);
    const collected = frame.locator('.materials-queue li').filter({ hasText: 'St. · 完成' }).getByText('打开笔记', { exact: true }).first();
    assert.equal(await collected.isEnabled(), true);
    const opened = context.waitForEvent('page', { timeout: 6000 });
    const aiNotes = frame.locator('.materials-queue li').filter({ hasText: '图片 3 · 匹配 · 高 · 合成核验依据' });
    await aiNotes.getByText('打开笔记', { exact: true }).first().press('Enter');
    const note = await opened;
    await note.waitForURL('https://www.xiaohongshu.com/explore/' + notes[0].id, { timeout: 5000 });
    await note.getByText('测试笔记').waitFor({ timeout: 3000 });
    await note.close();
    await aiNotes.getByText('下载封面', { exact: true }).first().press('Enter');
    let saved;
    for (let i = 0; i < 50 && !saved; i++) {
      await page.waitForTimeout(120);
      saved = await sw.evaluate(async () => (await chrome.downloads.search({ state: 'complete' }))
        .find(item => item.mime === 'image/webp')?.filename);
    }
    assert.ok(saved, '必须下载响应中提供的封面');
    assert.equal(hash(await readFile(saved)), hash(photo));
    await appWindow.getByRole('button', { name: '成品生产' }).click();
    const result = appWindow.getByRole('button', { name: '打开成品 1' });
    await result.waitFor();
    assert.deepEqual(production, [
      ['upload-init', 'image_3.jpg'], ['upload-chunk'], ['upload-complete'], ['submit', [referenceUrl]], ['status', productionId],
    ]);
    const resultPage = context.waitForEvent('page', { timeout: 6000 });
    await result.click();
    const openedResult = await resultPage;
    await openedResult.waitForURL(resultUrl);
    await openedResult.close();
    await appWindow.getByRole('button', { name: '物料准备' }).click();
  } catch (error) {
    console.log(
      (
        await frame
          .locator('.auto-oai-app')
          .textContent()
          .catch(() => '')
      ).slice(-1000),
    );
    throw error;
  }
  await appWindow.getByLabel('物料来源').selectOption('xhs-adapter');
  await appWindow.getByLabel('AI 筛选').selectOption('');
  await placeInput.fill('北京');
  await appWindow.getByLabel('附加要求').fill('夜景');
  await addPlaces.click();
  await appWindow.getByText('收集物料').click();
  await appWindow.locator('summary').filter({ hasText: '北京 · 失败' }).waitFor({ timeout: 15000 });
  await frame.getByRole('button', { name: '显示桌面' }).click();
  await frame.locator('#desktop-system-logs').click();
  await logs.getByText('收到搜索响应 · HTTP 429', { exact: true }).waitFor();
  await logs.getByText(/搜索图片失败 · 响应无效/).waitFor();
  await logs.getByRole('button', { name: '关闭日志' }).click();
  assert.equal(sent.length, 1);
  assert.equal(downloads, 1);
  offline = true;
  await page.reload();
  await ready();
  assert.equal(downloads, 1);
  offline = false;
  latest = 1;
  await page.reload();
  await ready();
  await page.waitForFunction(async (channel) => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open('webkernel-boot-v1');
      r.onsuccess = () => resolve(r.result);
    });
    return new Promise((resolve) => {
      const r = db.transaction('state').objectStore('state').get('queue');
      r.onsuccess = () => {
        db.close();
        resolve(r.result?.failed === channel && r.result?.active === 'A' && !r.result?.slots.B);
      };
    });
  }, images[1].channel);
  await ready();
  assert.equal(patchDownloads, 1);
  assert.equal(downloads, 1);
  await frame.locator('#desktop-location-check').click();
  await frame.locator('summary').filter({ hasText: place + ' · 完成' }).waitFor({ timeout: 30000 });
  await appWindow.getByRole('button', { name: '成品生产' }).click();
  await productionPanel.getByText(productionId, { exact: false }).waitFor();
  assert.equal(production.filter(([operation]) => operation === 'submit').length, 1);
  await page.goto('about:blank');
  await page.goto(url + '#recovery');
  const upload = page.locator('input[type=file]');
  await upload.setInputFiles({ name: 'bad.pat', mimeType: 'application/octet-stream', buffer: Buffer.from('{}') });
  await page.locator('#log .error').waitFor();
  await upload.setInputFiles({
    name: 'good.pat',
    mimeType: 'application/octet-stream',
    buffer: signSystem(payload, system, { version: recoveryVersion, sequence: 3 }).pat,
  });
  await ready();
  assert.ok((await page.locator('#log').textContent())?.includes(`v${recoveryVersion}`));
});
