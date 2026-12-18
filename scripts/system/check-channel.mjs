import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function checkChannel(previous, next, key) {
  function parse(raw) {
    const { body, signature, keyId } = JSON.parse(raw);
    const bytes = Buffer.from(body, 'base64');
    if (keyId !== 'system-v1' || !verify('RSA-SHA256', bytes, key, Buffer.from(signature, 'base64')))
      throw new Error('稳定通道签名无效。');
    const item = JSON.parse(bytes);
    if (
      item.schemaVersion !== 1 ||
      item.type !== 'system-image' ||
      !Number.isSafeInteger(item.sequence) ||
      item.sequence < 1 ||
      !Number.isSafeInteger(item.issued) ||
      !Number.isSafeInteger(item.expires) ||
      item.expires <= item.issued ||
      item.expires - item.issued > 180 * 86400000 ||
      item.releaseTag !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(item.releaseTag) ||
      !Array.isArray(item.revoked)
    )
      throw new Error('稳定通道格式无效。');
    return item;
  }
  const prior = parse(previous);
  const current = parse(next);
  if (
    current.expires <= Date.now() ||
    current.sequence < prior.sequence ||
    (current.sequence === prior.sequence && String(previous) !== String(next)) ||
    prior.revoked.some((hash) => !current.revoked.includes(hash))
  )
    throw new Error('通道过期、回退或缺少撤销记录。');
  return current;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = createPublicKey({
    key: Buffer.from(process.env.SYSTEM_PUBLIC_KEY_B64, 'base64'),
    type: 'spki',
    format: 'der',
  });
  checkChannel(await readFile(process.argv[2]), await readFile(process.argv[3]), key);
}
