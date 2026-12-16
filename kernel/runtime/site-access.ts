import { installedApps } from '../loader/manager';
import { readLimited } from '../loader/core-client';
import type { Image } from '../loader/image';

export async function siteAccess(image: Image, provides?: string) {
  const { modules } = image.system;
  async function authorizedOrigins(provides?: string) {
    const state = await installedApps();
    const enabled = (id: string) => {
      const app = state.apps.find((item) => item.entry.id === id);
      return (
        app?.enabled &&
        !state.revoked.includes(app.entry.manifestSha256) &&
        modules.find((m) => m.id === id)?.capabilities?.every((name) => app.grants.includes(name))
      );
    };
    const origins = modules
      .filter((m) => m.service && enabled(m.id))
      .flatMap((m) => [
        ...(m.dependencies ?? []),
        ...modules.filter(driver => driver.provides?.some(name =>
          (!provides || provides === name) && m.optionalRequires?.includes(name))).map(driver => driver.id),
      ])
      .filter(enabled)
      .map((id) => modules.find((m) => m.id === id))
      .filter((m) => !provides || m?.provides?.includes(provides))
      .flatMap((m) => m?.origins ?? []);
    return origins;
  }
  const origins = await authorizedOrigins(provides);
  async function allowed(raw: string, currentOrigins = origins) {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !currentOrigins.some((origin) => {
        const host = origin.slice(8, -2);
        return host.startsWith('*.')
          ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))
          : url.hostname === host;
      }) ||
      !(await chrome.permissions.contains({ origins: [url.origin + '/*'] }))
    )
      throw new Error('站点未授权。');
    return url;
  }
  return { origins, allowed, authorizedOrigins };
}

export async function imageBytes(url: URL) {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  });
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !/^image\/(jpeg|png|webp|avif)$/.test(type)) throw new Error('图片格式不受支持。');
  const bytes = new Uint8Array(await readLimited(response, 8 * 1024 * 1024, '图片过大。'));
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { type, base64: btoa(text) };
}

export async function openSearchSource(image: Image, raw: string, download: boolean) {
  const { allowed, origins } = await siteAccess(image, 'images.search.v1');
  const url = await allowed(raw);
  if (!download) {
    if (!origins.includes(url.origin + '/*')) throw new Error('未授权的笔记地址。');
    await chrome.tabs.create({ url: url.href, active: true });
    return;
  }
  const { type, base64 } = await imageBytes(url);
  await chrome.downloads.download({
    url: 'data:' + type + ';base64,' + base64,
    filename: 'cover.' + (type === 'image/jpeg' ? 'jpg' : type.slice(6)), conflictAction: 'uniquify',
  });
}
