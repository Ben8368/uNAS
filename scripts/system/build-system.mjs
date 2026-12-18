import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { compose } from './compose.mjs';
import { discoverApps, reservedIds } from './manifests.mjs';
import { checkChannel } from './check-channel.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const digest = (data) => createHash('sha256').update(data).digest('hex');
const encode = (value) => Buffer.from(JSON.stringify(value));
const spki = (key) => createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');

export async function compileSystem() {
  const work = await mkdtemp(join(root, 'dist-tmp-'));
  try {
    const releaseSourceConfig = await readFile(join(root, 'kernel/release-source.json'), 'utf8');
    await compose(work, 1, { instances: 1, appDirectory: 1 });
    const apps = await discoverApps();
    const modules = apps.map(
      ({
        id,
        runtime,
        entry,
        capabilities,
        dependencies,
        replaces,
        optionalRequires,
        hostApiVersion,
        minimumHostVersion,
        legacyBefore,
        origins,
        network,
        provides,
        background,
      }) => ({
        id,
        runtime,
        entry,
        capabilities,
        dependencies,
        replaces,
        optionalRequires,
        hostApiVersion,
        minimumHostVersion,
        legacyBefore,
        origins,
        network,
        provides,
        service: !!background,
      }),
    );
    for (const id of reservedIds) modules.push({ id, runtime: 'system' });
    const assets = new Map();
    const dir = join(work, 'resources');
    await cp(join(root, 'system/resources'), dir, { recursive: true });
    const icons = join(dir, 'static/app/icons/installed');
    await mkdir(icons, { recursive: true });
    for (const app of apps) {
      if (app.icon) await cp(join(app.folder, app.icon), join(icons, app.id + '.png'));
    }
    for (const file of await readdir(join(dir, 'static'), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath, file.name);
      const mime = { png: 'png', webp: 'webp', svg: 'svg+xml' }[file.name.split('.').pop()];
      if (!mime) throw new Error('存在未知静态资源 ' + file.name);
      assets.set(
        '/' + relative(dir, path).replaceAll('\\', '/'),
        'data:image/' + mime + ';base64,' + (await readFile(path)).toString('base64'),
      );
    }
    const result = await build({
      absWorkingDir: root,
      bundle: true,
      write: false,
      minify: true,
      legalComments: 'none',
      charset: 'utf8',
      platform: 'browser',
      target: 'chrome120',
      format: 'iife',
      jsx: 'automatic',
      define: {
        'process.env.NODE_ENV': '"production"',
        __CORE_DRIVER_PUBLIC_KEY_B64__: JSON.stringify(process.env.CORE_DRIVER_PUBLIC_KEY_B64 || ''),
        __RELEASE_SOURCE_CONFIG__: JSON.stringify(releaseSourceConfig),
      },
      alias: { '@os': root, '@product': join(work, 'generated'), '@webos': join(root, 'packages') },
      plugins: [
        {
          name: 'syscalls',
          setup(ctx) {
            ctx.onResolve({ filter: /^@kernel\// }, () => ({ path: join(root, 'packages/runtime-sdk/boot.ts') }));
          },
        },
      ],
      entryPoints: {
        desktop: 'system/shell/app/main.tsx',
        services: join(work, 'generated/services.ts'),
        theme: 'packages/ui/styles/globals.css',
      },
      outdir: join(work, 'out'),
    });
    function get(file) {
      const output = result.outputFiles.find((o) => o.path === join(work, 'out', file));
      if (!output || /sourceMappingURL|-----BEGIN [\w ]*PRIVATE KEY-----/.test(output.text))
        throw new Error('系统编译产物不合规 ' + file);
      return output.text;
    }
    const embed = (text) =>
      text.replace(/\/static\/[\w./-]+/g, (name) => {
        if (!assets.has(name)) throw new Error('缺少资源 ' + name);
        return assets.get(name);
      });
    return {
      modules,
      desktop: embed(get('desktop.js')),
      services: get('services.js'),
      theme: embed((await readFile(join(dir, 'workspace-startup.css'), 'utf8')) + get('theme.css')),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// PAT 和稳定通道共用一份签名清单。通道无需加载整个镜像即可应用撤销。
export function signSystem(system, key, { version, sequence, issued = Date.now(), revoked = [], releaseTag }) {
  const payload = JSON.stringify(system);
  const sha256 = digest(payload);
  if (
    !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    !Number.isSafeInteger(issued) ||
    !Array.isArray(revoked) ||
    revoked.length > 256 ||
    new Set(revoked).size !== revoked.length ||
    revoked.some((hash) => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || hash === sha256) ||
    key.asymmetricKeyType !== 'rsa' ||
    key.asymmetricKeyDetails.modulusLength < 2048
  )
    throw new Error('系统发行参数无效。');
  const body = encode({
    type: 'system-image',
    schemaVersion: 1,
    kernelApi: 1,
    version,
    sequence,
    issued,
    expires: issued + 180 * 86400000,
    sha256,
    revoked,
    ...(releaseTag && { releaseTag }),
  });
  const signature = sign('RSA-SHA256', body, key);
  if (!verify('RSA-SHA256', body, createPublicKey(key), signature)) throw new Error('系统签名自检失败。');
  const channel = JSON.stringify({
    keyId: 'system-v1',
    body: body.toString('base64'),
    signature: signature.toString('base64'),
  });
  const pat = encode({ channel, payload });
  if (pat.length > 16 * 1024 * 1024) throw new Error('镜像超过 16 MiB。');
  return { channel, pat };
}

export function createSystemPatch(base, target, key) {
  const previous = JSON.parse(base);
  const next = JSON.parse(target);
  const meta = checkChannel(previous.channel, next.channel, key);
  const baseSha256 = digest(previous.payload);
  const previousMeta = JSON.parse(Buffer.from(JSON.parse(previous.channel).body, 'base64'));
  if (baseSha256 !== previousMeta.sha256 || digest(next.payload) !== meta.sha256)
    throw new Error('不能从摘要不匹配的 PAT 生成系统补丁。');
  if (baseSha256 === meta.sha256 || meta.revoked.includes(baseSha256) || previousMeta.kernelApi !== meta.kernelApi) return;

  const before = JSON.parse(previous.payload);
  const after = JSON.parse(next.payload);
  const sections = ['desktop', 'services', 'theme', 'modules'];
  const changes = Object.fromEntries(sections.filter(section =>
    JSON.stringify(before[section]) !== JSON.stringify(after[section])).map(section => [section, after[section]]));
  if (JSON.stringify({ ...before, ...changes }) !== next.payload) return;
  const bytes = encode({ schemaVersion: 1, baseSha256, changes });
  if (bytes.length < Buffer.byteLength(target)) return { name: `from-${baseSha256}.patch`, bytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(await readFile(join(root, 'system/package.json')));
  const release = process.argv.includes('--release');
  const output = join(root, 'dist', release ? 'system' : 'preview');
  await mkdir(output, { recursive: true });
  let key,
    issued = Date.now();
  if (release) {
    if (!process.env.CORE_DRIVER_PUBLIC_KEY_B64) throw new Error('正式 WebOS 构建需要 CORE_DRIVER_PUBLIC_KEY_B64。');
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH));
    const item = event.release;
    issued = Date.parse(item?.published_at);
    if (
      process.env.GITHUB_EVENT_NAME !== 'release' ||
      event.action !== 'published' ||
      item.draft !== false ||
      item.prerelease !== false ||
      !/^\d{4}-\d{2}-\d{2}$/.test(item.tag_name) ||
      !(issued <= Date.now())
    )
      throw new Error('需要公开日期 Release 事件。');
    key = createPrivateKey(Buffer.from(process.env.SYSTEM_SIGNING_PRIVATE_KEY_B64, 'base64'));
    if (spki(key) !== process.env.SYSTEM_PUBLIC_KEY_B64) throw new Error('签名密钥与系统公钥不匹配。');
  } else {
    key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    await writeFile(join(output, 'preview.spki'), spki(key));
  }
  const { pat, channel } = signSystem(await compileSystem(), key, {
    version,
    sequence: issued,
    issued,
    releaseTag: release ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')).release.tag_name : undefined,
    revoked: JSON.parse(process.env.SYSTEM_REVOKED_SHA256 || '[]'),
  });
  await writeFile(join(output, 'WebOS-v' + version + '.pat'), pat);
  await writeFile(join(output, 'channel.json'), channel);
  if (release && process.env.SYSTEM_PATCH_BASE) {
    const base = await readFile(process.env.SYSTEM_PATCH_BASE);
    const patch = createSystemPatch(base, pat, createPublicKey(key));
    if (patch) await writeFile(join(output, patch.name), patch.bytes);
  }
  console.log('已生成 WebOS', version, 'PAT SHA-256', digest(pat));
}
