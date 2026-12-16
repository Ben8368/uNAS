import test from 'node:test';
import { copyKernelFixture } from './copy-kernel-fixture.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, sign, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const repo = 'https://ben8368.github.io/uNAS/releases/download/';
const branch = 'https://ben8368.github.io/uNAS/';
const wasmPath = 'core/target/wasm32-unknown-unknown/release/webos.wasm';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

const searchPage =
  '<meta charset="utf-8">' +
  Array.from(
    { length: 5 },
    (_, index) =>
      '<section class="note-item"><a class="cover" href="/explore/fixture-' +
      index +
      '"><img width="160" height="160" src="https://img.xhscdn.com/' +
      index +
      '.webp"></a></section>',
  ).join('');

const chatPage = `<meta charset="utf-8">
<div id="input-engine-container">
  <div data-testid="chat_input_input"><div contenteditable="true" style="height:40px"></div></div>
  <input type="file" data-testid="upload-file-input" multiple>
  <button data-testid="chat_input_action_mode">对话</button>
  <div data-testid="attachment_area"></div>
</div>
<pre data-message-role="assistant"></pre>
<script>
  const file = document.querySelector('input');
  const reply = document.querySelector('pre');
  const previews = document.querySelector('[data-testid=attachment_area]');
  const token = location.pathname.split('/').at(-1);
  function restore() { reply.textContent = localStorage.getItem('reply-' + token) || ''; }
  file.onchange = () => {
    previews.replaceChildren(...Array.from(file.files, (item, index) => {
      const card = document.createElement('div');
      card.dataset.kind = 'image';
      card.setAttribute('aria-label', item.name);
      card.textContent = item.name;
      const state = { type: 'image', status: 'Uploading', fileName: item.name, size: item.size,
        localKey: 'local-' + index, imageWidth: 160, imageHeight: 160 };
      card.__reactFiber$test = { return: { memoizedProps: { attachmentState: state } } };
      setTimeout(() => Object.assign(state, { status: 'Normal', fileKey: 'remote-' + index, uploadPercent: 100 }),
        100 * (5 - index));
      return card;
    }));
    const send = document.createElement('button');
    send.setAttribute('aria-label', '发送');
    send.textContent = '发送';
    send.onclick = () => { localStorage.setItem('clicked', '1'); };
    previews.after(send);
  };
  window.seedReply = task => {
    const images = Array.from({ length: 5 }, (_, i) => ({ index: i + 1, result: '匹配', confidence: '高', reason: '合成核验依据' }));
    localStorage.setItem('reply-' + token, JSON.stringify({ task, images }) + '\\nEND_' + task);
    restore();
  };
  restore();
</script>`;

test('Chromium 引导、应用中心、离线启动及双槽恢复', { timeout: 120000 }, async (t) => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { compileSystem, createSystemPatch, signSystem } = await import(pathToFileURL(join(root, 'scripts/system/build-system.mjs')));
  const { buildAppDistribution } = await import(pathToFileURL(join(root, 'scripts/system/build-app-distribution.mjs')));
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

  const payload = await compileSystem();
  const images = [
    signSystem(payload, system, { version: osVersion, sequence: 1 }),
    signSystem({ ...payload, desktop: 'throw Error("test failure")' }, system, { version: nextVersion(osVersion), sequence: 2 }),
  ];
  const patch = createSystemPatch(images[0].pat, images[1].pat, createPublicKey(system));
  assert.ok(patch);
  const packages = await buildAppDistribution({ key: app, output: temp, sequence: 1 });
  // 为合成站点预留路由接管时间，所有外部 DNS 已禁用。
  const background = join(temp, 'kernel', 'background-entry.ts');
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
  await writeFile(
    background,
    (await readFile(background, 'utf8')) +
      "\nconst createTab = chrome.tabs.create.bind(chrome.tabs);\nchrome.tabs.create = async options => {\n  if (!options.url?.startsWith('https://www.')) return createTab(options);\n  const tab = await createTab({ ...options, url: 'about:blank' });\n  await new Promise(resolve => setTimeout(resolve, 500));\n  return chrome.tabs.update(tab.id, { url: options.url });\n};\n",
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
  const photo = await readFile(join(root, 'system/resources/static/wallpaper.webp'));
  context = await chromium.launchPersistentContext(join(temp, 'profile'), {
    headless: true,
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + dir,
      '--load-extension=' + dir,
    ],
    viewport: { width: 1024, height: 720 },
  });
  const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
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
  const conversationId = '12345678901234567';
  await context.route('https://**/*', async (route) => {
    const url = route.request().url();
    const name = new URL(url).pathname;
    if (offline) return route.abort();
    if (assets.has(url)) return route.fulfill({ body: assets.get(url) });
    if (url.startsWith('https://img.xhscdn.com/'))
      return route.fulfill({ body: photo, contentType: 'image/webp' });
    if (url.startsWith('https://www.xiaohongshu.com/'))
      return route.fulfill({ body: searchPage, contentType: 'text/html' });
    if (url.startsWith('https://www.doubao.com/') && name === '/chat/completion') {
      const { messages } = route.request().postDataJSON();
      const [files, prompt] = messages[0].content_block;
      const attachments = files.content.attachment_block.attachments;
      const token = prompt.content.text_block.text.match(/LC[a-zA-Z0-9]{20}/)[0];
      sent.push({ token, attachments });
      const ack = JSON.stringify({ ack_client_meta: { conversation_id: conversationId } });
      return route.fulfill({ contentType: 'text/event-stream',
        body: 'event: SSE_ACK\ndata: ' + ack + '\n\nevent: SSE_REPLY_END\ndata: {"end_type":1}\n\n' });
    }
    if (url.startsWith('https://www.doubao.com/'))
      return route.fulfill({ body: chatPage, contentType: 'text/html' });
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
  await frame.locator('.icon-grid button').first().click();
  for (const name of ['小红书', '豆包', 'AutoOAI', '安全中心']) {
    await frame.getByLabel('安装' + name, { exact: true }).click();
    await frame.getByRole('button', { name: /^(授权并安装|确认安装)$/ }).click();
    await frame.getByLabel('安装' + name, { exact: true }).waitFor({ state: 'detached' });
  }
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
  await frame.getByLabel(/或粘贴地点/).fill('杭州西湖');
  await frame.getByText('加入队列').click();
  await frame.locator('summary').filter({ hasText: '杭州西湖 · 待处理' }).waitFor();
  await frame.getByRole('checkbox').check();
  await frame.getByText('开始核验').click();
  try {
    await frame.locator('summary').filter({ hasText: '运行中' }).waitFor();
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
    assert.deepEqual(sent[0].attachments.map(item => item.image.key), [0, 1, 2, 3, 4].map(i => 'remote-' + i));
    assert.equal(await chat.evaluate(() => localStorage.getItem('clicked')), null);
    // 关闭桌面后，独立的后台应继续读取并持久化结果。
    await page.goto('about:blank');
    await chat.evaluate((token) => window.seedReply(token), sent[0].token);
    await page.waitForTimeout(4800);
    await page.goto(url);
    await ready();
    await frame.locator('#desktop-location-check').click();
    await frame.locator('summary').filter({ hasText: '杭州西湖 · 完成' }).waitFor({ timeout: 16000 });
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
  await frame.locator('summary').filter({ hasText: '杭州西湖 · 完成' }).waitFor();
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
