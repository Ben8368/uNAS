import config from '../release-source.json';

function segment(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) throw new Error('发行源路径无效。');
  return value;
}

function coordinate(value: string) {
  if (typeof value !== 'string' || value.split('/').length !== 2) throw new Error('发行源仓库无效。');
  return value.split('/').map(segment).join('/');
}

// 配置仅来自构建输入。签名密钥、协议和下载域名不由目录或应用控制。
export function createReleaseSource(settings: Omit<typeof config, 'pagesBase'> & { pagesBase?: string }) {
  if (settings?.schemaVersion !== 1) throw new Error('发行源配置版本无效。');
  const repository = coordinate(settings.repository);
  const branch = segment(settings.branch);
  const extensionRepository = coordinate(settings.extensionRepository);
  const [owner, project] = repository.split('/');
  const pagesBase = settings.pagesBase;
  if (pagesBase !== undefined && pagesBase !== `https://${owner.toLowerCase()}.github.io/${project}/`)
    throw new Error('Pages 发行源必须使用项目的 HTTPS 地址。');
  const assets = pagesBase ? new URL('releases/download/', pagesBase) : undefined;
  return Object.freeze({
    index(path: string) {
      const file = path.split('/').map(segment).join('/');
      return pagesBase ? pagesBase + file : `https://raw.githubusercontent.com/${repository}/${branch}/${file}`;
    },
    asset(tag: string, name: string) {
      const base = assets?.href ?? `https://github.com/${repository}/releases/download/`;
      return base + `${segment(tag)}/${segment(name)}`;
    },
    extensionReleasePage(version: string, tag?: string) {
      const target = segment(tag || 'v' + version);
      if (pagesBase && !tag) return `${pagesBase}#kernel-v${segment(version)}`;
      return `https://github.com/${extensionRepository}/releases/tag/${target}`;
    },
    acceptsAsset(source: string) {
      try {
        const url = new URL(source);
        if (url.protocol !== 'https:' || url.username || url.password) return false;
        if (assets) return url.origin === assets.origin && url.pathname.startsWith(assets.pathname);
        return url.origin === 'https://github.com' || url.origin === 'https://release-assets.githubusercontent.com';
      } catch {
        return false;
      }
    },
  });
}

export const releaseSource = createReleaseSource(config);
export const extensionReleasePage = releaseSource.extensionReleasePage;
