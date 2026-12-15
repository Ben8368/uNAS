import { execFileSync } from 'node:child_process';

export const distributionRepository = process.env.GITHUB_REPOSITORY || 'Ben8368/uNAS';

export function listReleases(repository) {
  const pages = execFileSync('gh', ['api', '--paginate', '--slurp',
    `repos/${repository}/releases?per_page=100`], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(pages).flat();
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
