import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import source from '../../kernel/release-source.json' with { type: 'json' };

export const distributionRepository = process.env.GITHUB_REPOSITORY || 'Ben8368/uNAS';
export const publicationMarker = 'release-ready.json';

export function uploadedAsset(release, name) {
  return release?.assets.find(asset => asset.name === name && asset.state === 'uploaded'
    && asset.size > 0 && /^sha256:[a-f0-9]{64}$/.test(asset.digest));
}

export function datedPublications(releases) {
  return releases.filter(release => !release.draft && !release.prerelease
    && /^\d{4}-\d{2}-\d{2}$/.test(release.tag_name) && uploadedAsset(release, publicationMarker))
    .sort((left, right) => right.tag_name.localeCompare(left.tag_name));
}

export async function readPagesFile(path, allowMissing = false) {
  const response = await fetch(new URL(path, source.pagesBase), {
    redirect: 'error', signal: AbortSignal.timeout(60_000), cache: 'no-store',
  });
  if (allowMissing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(`读取 Pages 的 ${path} 失败，HTTP ${response.status}。`);
  return Buffer.from(await response.arrayBuffer());
}

export function listReleases(repository) {
  const pages = execFileSync('gh', ['api', '--paginate', '--slurp',
    `repos/${repository}/releases?per_page=100`], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(pages).flat();
}

export function downloadReleaseAsset(repository, tag, name) {
  const directory = mkdtempSync(join(tmpdir(), 'unas-release-asset-'));
  const destination = join(directory, 'asset');
  try {
    execFileSync('gh', ['release', 'download', tag, '--repo', repository,
      '--pattern', name, '--output', destination], { timeout: 60_000 });
    if (statSync(destination).size > 32 * 1024 * 1024) throw new Error(`${name} 超出发行文件大小限制。`);
    return readFileSync(destination);
  } finally {
    rmSync(destination, { force: true });
    rmdirSync(directory);
  }
}

export function stableReleaseByTag(releases, tag) {
  if (!/^(core-)?v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`无效的稳定版标签 ${tag}。`);
  const matches = releases.filter(release => release.tag_name === tag && !release.draft && !release.prerelease);
  if (matches.length !== 1) throw new Error(`无法唯一找到稳定版 ${tag} 的发布记录，请检查发布状态和读取权限。`);
  return matches[0];
}

export function readStableReleaseByTag(repository, tag, readList = () => listReleases(repository), readTag = () => {
  const json = execFileSync('gh', ['api', `repos/${repository}/releases/tags/${tag}`], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(json);
}) {
  if (!/^(core-)?v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`无效的稳定版标签 ${tag}。`);
  let release;
  try {
    release = readTag();
  } catch (error) {
    // 单标签接口返回 404 时，使用分页列表再次核对，其他错误直接上报。
    if (!/\bHTTP 404\b/.test(String(error.stderr ?? ''))) throw error;
    return stableReleaseByTag(readList(), tag);
  }
  return stableReleaseByTag([release], tag);
}
