// uNAS 的首发版本从 0.0.1 开始，早期独立项目的发行版本从 0.1.0 起。
export function isInitialUnasVersion(version) {
  return typeof version === 'string' && /^0\.0\.[1-9]\d{0,4}$/.test(version);
}
