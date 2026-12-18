import { createHash } from 'node:crypto';

const day = 24 * 60 * 60 * 1000;

export const cadenceAnchor = '2026-12-16';

export function releaseDate(createdAt) {
  const time = Date.parse(createdAt);
  if (!Number.isFinite(time)) throw new Error('发行创建时间无效。');
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function planRelease(createdAt) {
  const date = releaseDate(createdAt);
  const from = Date.parse(cadenceAnchor + 'T00:00:00.000Z');
  const current = Date.parse(date + 'T00:00:00.000Z');
  const days = Math.floor((current - from) / day);
  if (days < 0) throw new Error('发行日期早于发行锚点。');
  const systemCadence = days % 7 === 0;
  const kernelCadence = days % 28 === 0;
  return {
    date,
    tag: date,
    apps: true,
    drivers: true,
    weekly: systemCadence,
    system: systemCadence,
    kernel: kernelCadence,
    systemCadence,
    kernelCadence,
  };
}

export function isReleaseTag(tag) {
  return typeof tag === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tag);
}

export function sourceDigest(value) {
  return createHash('sha256').update(value).digest('hex');
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const createdAt = process.env.RELEASE_CREATED_AT ?? new Date().toISOString();
  console.log(JSON.stringify(planRelease(createdAt)));
}
