const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function segment(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) {
    throw new Error('发行源路径无效。');
  }
  return value;
}

export function createReleaseSource(settings: {
  schemaVersion: number;
  repository: string;
  branch: string;
  extensionRepository: string;
  pagesBase?: string;
}) {
  if (settings?.schemaVersion !== 1) throw new Error('发行源配置版本无效。');
  const repository = settings.repository.split('/').map(segment).join('/');
  const branch = segment(settings.branch);
  const extensionRepository = settings.extensionRepository.split('/').map(segment).join('/');
  if (repository.split('/').length !== 2 || extensionRepository.split('/').length !== 2) {
    throw new Error('发行源仓库无效。');
  }
  const [owner, project] = repository.split('/');
  const pagesBase = settings.pagesBase;
  if (pagesBase !== undefined && pagesBase !== `https://${owner.toLowerCase()}.github.io/${project}/`) {
    throw new Error('Pages 发行源必须使用项目的 HTTPS 地址。');
  }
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

export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function decodeBase64(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || !value.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('签名文档的编码无效。');
  }
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export async function verifySignedDocument(text: string, publicKey: string, keyId: string, type: string, label: string) {
  const envelope = JSON.parse(text);
  if (envelope?.keyId !== keyId) throw new Error(`${label}签名的密钥标识无效。`);
  const body = decodeBase64(envelope.body);
  const signature = decodeBase64(envelope.signature);
  const key = await crypto.subtle.importKey('spki', decodeBase64(publicKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, body)) {
    throw new Error(`${label}签名验证失败。`);
  }
  const document = JSON.parse(decoder.decode(body));
  if (document?.type !== type || document.schemaVersion !== 1) throw new Error(`${label}签名文档的协议版本无效。`);
  return { document, digest: await sha256(body) };
}

export async function downloadSignedFile(
  url: string,
  maxBytes: number,
  index: boolean,
  error: string,
  acceptsAsset: (source: string) => boolean,
) {
  const response = await fetch(url, {
    credentials: 'omit', cache: 'no-store', redirect: index ? 'error' : 'follow', signal: AbortSignal.timeout(10_000),
  }).catch(() => { throw new Error(error); });
  if (!response.ok || (index ? response.url !== url : !acceptsAsset(response.url))) throw new Error(error);
  const reader = response.body?.getReader();
  if (!reader) throw new Error(error);
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error('签名分发文件超过大小限制或无法读取。');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(bytes);
}
