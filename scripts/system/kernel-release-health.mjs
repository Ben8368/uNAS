const lease = 30 * 86400000;

export function assertKernelReleaseHealth(config, release, meta, now = Date.now()) {
  const published = Date.parse(release.published_at);
  const buildId = 'github-release-' + release.id;
  const { version } = meta;
  const tag = config.releaseTags?.[version] ?? ('v' + version);
  if (release.draft || release.prerelease || !Number.isSafeInteger(release.id) || release.id < 1
    || !Number.isFinite(published) || config.releaseWindows?.[version] !== new Date(published).toISOString()
    || config.releaseBuildIds?.[version] !== buildId || tag !== release.tag_name
    || !Array.isArray(config.revokedBuildIds) || config.revokedBuildIds.includes(buildId)
    || meta.buildId !== buildId || (meta.releaseTag ?? ('v' + version)) !== tag
    || meta.releasedAt !== config.releaseWindows[version]) {
    throw new Error('WebKernel 的发布登记、标签或构建 ID 与发布凭证不一致，或构建已撤销。');
  }
  const expires = published + lease;
  if (published > now || now >= expires || meta.expiresAt !== new Date(expires).toISOString()) {
    throw new Error('WebKernel 的 30 天发布授权尚未生效、已到期或凭证有效期不一致。');
  }
  return { remaining: expires - now };
}
