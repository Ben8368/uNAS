import { execFileSync } from 'node:child_process';
import { sha256 } from './release-audit.mjs';
import { compareVersions, validRequirements, versionPattern } from './app-compatibility.mjs';
import { isInitialUnasVersion } from '../../kernel/security/release-series.mjs';
import { distributionRepository, listReleases } from './release-metadata.mjs';

const appIdPattern = /^[a-z][a-z0-9-]{0,39}$/;
const entryPattern = /^[a-z][a-z0-9-]{0,48}\.(?:js|json)$/;
const digestPattern = /^[a-f0-9]{64}$/;
const manifestName = 'app-manifest.json';
const maxCatalogLifetime = 30 * 24 * 60 * 60 * 1000;

export function publishedAppReleases() {
  return listReleases(distributionRepository);
}

function downloadPackageManifest(tag) {
  return execFileSync('gh', ['release', 'download', tag, '-R', distributionRepository,
    '--pattern', manifestName, '--output', '-'], { maxBuffer: 64 * 1024, timeout: 30_000 });
}

export function assertAppReleaseAssets(catalog, releases, readManifest = downloadPackageManifest) {
  const byTag = new Map(releases.filter(release => !release.draft).map(release => [release.tag_name, release]));
  return catalog.apps.map(({ id, version, manifestSha256, wpkSha256, requirements }) => {
    if (!appIdPattern.test(id) || !versionPattern.test(version) || !digestPattern.test(manifestSha256)) {
      throw new Error('应用目录中的发布坐标或清单摘要无效。');
    }
    const tag = catalog.apps.find(item => item.id === id)?.releaseTag || `app-${id}-v${version}`;
    const release = byTag.get(tag);
    if (!release) throw new Error(`${tag} 缺少公开的 GitHub Release。`);
    const files = release.assets.filter(asset => asset.state === 'uploaded' && asset.size > 0);
    if (wpkSha256 !== undefined && (!digestPattern.test(wpkSha256) || !files.some(file => file.name === id + '.wpk' && file.digest === 'sha256:' + wpkSha256))) throw new Error(tag + ' 的 WPK 摘要无效。');
    const unified = /^\d{4}-\d{2}-\d{2}$/.test(tag);
    if (unified) {
      const name = catalog.apps.find(item => item.id === id)?.assetName || `${id}.wpk`;
      const wpk = files.find(asset => asset.name === name);
      if (!wpk || wpkSha256 !== wpk.digest?.slice(7)) throw new Error(`${tag} 的 ${name} 缺失或摘要不一致。`);
      const packed = JSON.parse(readManifest(tag, name));
      if (packed.schemaVersion !== 1 || typeof packed.manifestText !== 'string' || sha256(Buffer.from(packed.manifestText)) !== manifestSha256) throw new Error(`${tag} 的应用清单摘要不一致。`);
      const envelope = JSON.parse(packed.manifestText);
      const pkg = JSON.parse(Buffer.from(envelope.body, 'base64'));
      const entry = pkg.entry;
      if (pkg.type !== 'app-package' || pkg.id !== id || pkg.version !== version || !entryPattern.test(entry?.file)) throw new Error(`${tag} 的已签名应用清单无效。`);
      const source = Buffer.from(packed.source || '', 'utf8');
      if (source.length !== entry.size || sha256(source) !== entry.sha256) throw new Error(`${tag} 的应用入口摘要不一致。`);
      return pkg;
    }
    const manifest = files.find(asset => asset.name === manifestName);
    if (manifest?.digest !== `sha256:${manifestSha256}`) {
      throw new Error(`${tag} 的 ${manifestName} 缺失或 SHA-256 与签名目录不一致。`);
    }
    const bytes = readManifest(tag);
    if (sha256(bytes) !== manifestSha256) {
      throw new Error(`${tag} 下载的清单 SHA-256 与签名目录不一致。`);
    }
    // 目录签名绑定完整包清单的原始字节，清单再绑定入口。
    const { body } = JSON.parse(bytes);
    const pkg = JSON.parse(Buffer.from(body, 'base64'));
    const { entry } = pkg;
    if (pkg.type !== 'app-package' || pkg.schemaVersion !== 1 || pkg.id !== id || pkg.version !== version
        || !versionPattern.test(pkg.minimumHostVersion) || !entryPattern.test(entry?.file)
        || entry.file === manifestName || !digestPattern.test(entry.sha256)) {
      throw new Error(`${tag} 的已签名应用清单无效。`);
    }
    if (requirements !== undefined && (!validRequirements(requirements) || requirements.minimumHostVersion !== pkg.minimumHostVersion
      || requirements.hostApiVersion !== pkg.hostApiVersion || requirements.runtime !== pkg.runtime
      || JSON.stringify(requirements.capabilities) !== JSON.stringify(pkg.capabilities))) {
      throw new Error(`${tag} 的目录兼容性声明与签名包不符。`);
    }
    const asset = files.find(file => file.name === entry.file);
    if (asset?.size !== entry.size || asset?.digest !== `sha256:${entry.sha256}`) {
      throw new Error(`${tag} 的 ${entry.file} 缺失或与签名清单中的字节数及 SHA-256 不一致。`);
    }
    return pkg;
  });
}

export function assertAppCatalogCurrent(catalog, now = Date.now()) {
  const issued = Date.parse(catalog.issuedAt);
  const expires = Date.parse(catalog.expiresAt);
  if (!(issued <= now && now < expires && expires - issued <= maxCatalogLifetime)) {
    throw new Error('签名应用目录尚未生效、已经到期或有效期无效。');
  }
}

export function assertAppCatalogAvailability(catalog, packages, modules, extensionVersion) {
  const active = new Set(catalog.apps.filter(app => !catalog.revokedManifestDigests.includes(app.manifestSha256)).map(app => app.id));
  const available = new Map(packages.filter(app => active.has(app.id)
    && compareVersions(extensionVersion, app.minimumHostVersion) >= 0).map(app => [app.id, app]));
  const missing = new Set();
  for (const { id, dependencies, minimumHostVersion, legacyBefore } of modules) {
    if (!dependencies?.length || compareVersions(extensionVersion, minimumHostVersion) < 0) continue;
    const installed = available.get(id);
    if (!installed || (legacyBefore && !isInitialUnasVersion(installed.version) && compareVersions(installed.version, legacyBefore) < 0)) {
      missing.add(legacyBefore ? `${id} v${legacyBefore} 或更高版本` : id);
    }
    for (const required of dependencies) if (!available.has(required)) missing.add(required);
  }
  if (missing.size) {
    throw new Error(`扩展 v${extensionVersion} 的已发布应用目录缺少 ${[...missing].join('、')}。`);
  }
}
