import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverApps, validateManifest } from '../../scripts/system/manifests.mjs';

test('新桌面应用无需内核注册，拒绝路径穿越、重复权限和错误 API', async t => {
  const base = await mkdtemp(join(tmpdir(), 'webos-discovery-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dir = join(base, 'apps', 'example');
  await mkdir(dir, { recursive: true });
  await mkdir(join(base, 'drivers'));
  const meta = { id: 'example', title: '新应用', description: '', version: '1.0.0', minimumHostVersion: '0.2.3',
    schemaVersion: 1, osApi: 1, kernelApi: 1, runtime: 'desktop', hostApiVersion: 4, capabilities: [], ui: 'App.tsx' };
  await writeFile(join(dir, 'app.manifest.json'), JSON.stringify(meta));
  await writeFile(join(dir, 'desktop.json'), JSON.stringify({ app: 'example' }));
  await writeFile(join(dir, 'App.tsx'), 'export default function App() { return null }');
  assert.deepEqual((await discoverApps(base)).map(app => app.id), ['example']);
  assert.throws(() => validateManifest(meta, 'system-settings'));
  for (const invalid of [{ ui: '../App.tsx' }, { kernelApi: 2 }, { entry: 'app.js' }, { id: 'app-center' },
    { id: 'system-settings' }, { id: 'kernel' },
    { capabilities: ['tabs'] }, { runtime: 'javascript', ui: undefined, hostApiVersion: 3,
      capabilities: ['host.capabilities', 'host.capabilities'] }]) {
    assert.throws(() => validateManifest({ ...meta, ...invalid }, meta.id));
  }
});

test('文本输入能力要求兼容宿主，工作台 SDK 不依赖安装存储', async () => {
  const meta = {
    id: 'text-input', title: '文本输入', description: '', version: '1.0.0', minimumHostVersion: '0.2.5',
    schemaVersion: 1, osApi: 1, kernelApi: 1, runtime: 'javascript', hostApiVersion: 3, sdk: 3,
    capabilities: ['input.text'], controls: ['trim', 'unique'], view: { version: 1, placeholder: '输入文本', rows: 6 },
  };
  assert.throws(() => validateManifest({ ...meta, sdk: 3, capabilities: [], minimumHostVersion: '0.2.4' }, meta.id));
  assert.doesNotThrow(() => validateManifest({ ...meta, sdk: 2, view: undefined, controls: undefined, capabilities: [], minimumHostVersion: '0.2.4' }, meta.id));
  for (const controls of [['html'], ['trim', 'trim'], 'unique', [null], ['unique', 'trim', 'unique']]) {
    assert.throws(() => validateManifest({ ...meta, controls }, meta.id));
  }
  for (const patch of [{ version: 99 }, { rows: 11 }, { html: '<p>' }, { placeholder: '' }]) {
    assert.throws(() => validateManifest({ ...meta, view: { ...meta.view, ...patch } }, meta.id));
  }
  for (const minimumHostVersion of ['0.0.0', '0.1.99', '0.2.4', ['0.2.5']]) {
    assert.throws(() => validateManifest({ ...meta, minimumHostVersion }, meta.id));
  }
  for (const minimumHostVersion of ['0.0.1', '0.2.5', '0.2.10', '1.0.0']) {
    assert.doesNotThrow(() => validateManifest({ ...meta, minimumHostVersion }, meta.id));
  }
  assert.doesNotMatch(await readFile('packages/runtime-sdk/client.ts', 'utf8'), /appStorageKey|InstalledSnapshot|localStorageArea/);
});

test('应用目录按产品名称组织，安装 ID 保持兼容', async () => {
  const modules = await discoverApps();
  const directories = Object.fromEntries(modules.map(({ dir, id }) => [dir, id]));
  assert.equal(directories['apps/auto-oai'], 'location-check');
  assert.equal(directories['apps/file-manager'], 'workspace-settings');
  assert.equal(directories['apps/downloads'], 'fetcher');
});

test('用户态不访问 Chrome 全局、内核源码或其他应用内部模块', async () => {
  for (const dir of ['system', 'packages', 'apps', 'drivers']) {
    for (const path of await readdir(dir, { recursive: true })) {
      if (!/\.[jt]sx?$/.test(path)) continue;
      const file = join(dir, path);
      const source = await readFile(file, 'utf8');
      assert.doesNotMatch(source, /\bchrome\s*\??\.\w|auto-oai-src/, file);
      for (const [, spec] of source.matchAll(/(?:from\s*|import\s*\(?\s*)['"]([^'"]+)['"]/g)) {
        const target = spec.startsWith('.') ? relative('.', resolve(file, '..', spec)).replaceAll('\\', '/') : spec.replace(/^@os\//, '');
        assert.ok(!target.startsWith('kernel/'), file);
        if (target.startsWith('drivers/')) assert.ok(dir === 'drivers' && target.split('/')[1] === path.split(/[\\/]/)[0], file);
        if (target.startsWith('apps/')) assert.ok(dir === 'apps' && target.split('/')[1] === path.split(/[\\/]/)[0], file);
      }
    }
  }
});

test('驱动必须声明唯一的版本化能力和本地服务，SDK 不含站点规则', async () => {
  for (const file of await readdir('packages/driver-sdk')) {
    const source = await readFile(join('packages/driver-sdk', file), 'utf8');
    assert.doesNotMatch(source, /xhs|xiaohongshu|doubao|小红书|豆包|https?:\/\//i, file);
  }
  const meta = JSON.parse(await readFile('drivers/xhs/app.manifest.json', 'utf8'));
  for (const invalid of [{ service: undefined }, { service: '../service.ts' }, { service: 'remote.js' },
    { provides: ['images.search.v1', 'images.search.v1'] }, { provides: ['images..search.v1'] },
    { provides: ['images.search'] }, { id: 'kernel' }]) {
    assert.throws(() => validateManifest({ ...meta, ...invalid }, 'demo'));
  }
  const driver = validateManifest({ ...meta, provides: ['images.search.v1', 'notes.read.v2'] }, 'demo');
  assert.equal(driver.provides.length, 2);
});
