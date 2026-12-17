import { execFileSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { sha256 } from './system/release-audit.mjs';
import { readAppCatalog, readAppPublicKey } from './system/build-app-distribution.mjs';
import { readDriverCatalog } from './system/build-driver-distribution.mjs';
import { checkChannel } from './system/check-channel.mjs';
import { compareVersions } from './system/app-compatibility.mjs';
import { discoverApps } from './system/manifests.mjs';

const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_SHA: source } = process.env;
const kernelPath = 'kernel/package.json';
const configPath = 'registry/runtime-config.json';
const read = path => JSON.parse(readFileSync(path));

export function planRelease(createdAt) {
  const date = new Date(Date.parse(createdAt) + 8 * 3600_000).toISOString().slice(0, 10);
  const monthly = date.endsWith('-01');
  const weekly = new Date(date).getUTCDay() === 1;
  const kind = monthly ? 'monthly' : weekly ? 'weekly' : 'daily';
  const title = 'uNAS ' + { monthly: '月度稳定版', weekly: '周版', daily: '日版' }[kind] + ' ' + date;
  return { date, kind, title, monthly, system: monthly || weekly };
}

export function kernelVersion(version, config) {
  const parts = version.split('.').map(Number);
  if (!/^\d+\.\d+\.\d+$/.test(version) || parts.join('.') !== version || version === '0.0.0')
    throw new Error('内核版本格式无效。');
  const registered = Object.keys(config.releaseWindows);
  if (registered.some(item => compareVersions(item, version) > 0)) throw new Error('内核版本回退。');
  if (registered.includes(version)) parts[2]++;
  if (parts.some(n => n > 65535)) throw new Error('请在 kernel/package.json 提高内核版本。');
  return parts.join('.');
}

export function registerKernel(config, release) {
  const version = release.tag_name.slice(1);
  const build = 'github-release-' + release.id;
  const time = new Date(release.published_at).toISOString();
  if (release.draft !== false || release.prerelease !== false || !release.published_at ||
      !/^v\d+\.\d+\.\d+$/.test(release.tag_name) ||
      Object.keys(config.releaseWindows).some(item => compareVersions(item, version) > 0) ||
      !Number.isSafeInteger(release.id) || release.id < 1 || config.revokedBuildIds.includes(build) ||
      (version in config.releaseWindows && config.releaseWindows[version] !== time) ||
      (version in config.releaseBuildIds && config.releaseBuildIds[version] !== build))
    throw new Error('内核发布记录冲突或已撤销。');
  config.releaseWindows[version] = time;
  config.releaseBuildIds[version] = build;
}

function gh(args, input) {
  return execFileSync('gh', args, { input, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
}

function api(path, data, method = 'POST') {
  const args = ['api', path === 'graphql' ? path : 'repos/' + repo + '/' + path];
  if (data) args.push('--method', method, '--input', '-');
  return JSON.parse(gh(args, JSON.stringify(data)));
}

// 只允许在预期的 main 提交上更新一个文件，分支前移时由 GitHub 拒绝写入。
function commit(path, value, headline, expectedHeadOid) {
  const contents = Buffer.from(JSON.stringify(value, null, 2) + '\n').toString('base64');
  const result = api('graphql', {
    query: 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}',
    variables: { input: {
      branch: { repositoryNameWithOwner: repo, branchName: 'main' }, expectedHeadOid,
      message: { headline }, fileChanges: { additions: [{ path, contents }] },
    } },
  });
  return result.data.createCommitOnBranch.commit.oid;
}

async function dispatch(workflow, ref, sha) {
  // 使用返回运行 ID 的 API，避免按“最近一次运行”误取其他提交的产物。
  const result = gh(['api', '-H', 'X-GitHub-Api-Version: 2026-03-10',
    'repos/' + repo + '/actions/workflows/' + workflow + '/dispatches', '-f', 'ref=' + ref]);
  const { workflow_run_id: id, html_url: url } = JSON.parse(result);
  if (!Number.isSafeInteger(id)) throw new Error('未取得工作流运行编号。');
  console.log(workflow, url);
  for (;;) {
    await delay(10_000);
    const run = api('actions/runs/' + id);
    if (run.head_sha !== sha || run.event !== 'workflow_dispatch') throw new Error('子任务来源不匹配。');
    if (run.status !== 'completed') continue;
    if (run.conclusion !== 'success') throw new Error(workflow + ' 未成功完成。');
    return String(id);
  }
}

function download(id, kind) {
  gh(['run', 'download', id, '--name', 'bundle-' + kind, '--dir', 'dist/bundle']);
}

async function buildSystem(date) {
  const tag = 'os-vbundle-' + date;
  const ref = 'refs/tags/' + tag;
  const current = api('git/matching-refs/tags/' + tag).find(item => item.ref === ref);
  if (!current) api('git/refs', { ref, sha: source });
  else if (current.object.sha !== source) throw new Error(tag + ' 已指向其他提交。');
  download(await dispatch('scheduled-release.yml', tag, source), 'system');
}

export function checkFiles(expected, actual) {
  if (expected.length !== actual.length || expected.some(name => !actual.includes(name)))
    throw new Error('合集文件不完整或包含意外文件。');
}

async function collect(plan) {
  download(runId, 'app');
  download(runId, 'driver');
  if (plan.system) await buildSystem(plan.date);
  const names = (await discoverApps()).map(app => 'app-' + app.id + '-v' + app.version + '.wpk');
  const driver = read('drivers/xhs/driver.json');
  names.push('driver-' + driver.id + '-v' + driver.version + '.json');
  if (plan.system) names.push('WebOS-v' + read('system/package.json').version + '.pat');
  checkFiles(names, readdirSync('dist/bundle'));
  return names;
}

function publishAssets(release, names) {
  const tag = release.tag_name;
  const uploaded = new Set(release.assets.filter(asset => asset.state === 'uploaded').map(asset => asset.name));
  const incomplete = release.assets.filter(asset => names.includes(asset.name) && asset.state !== 'uploaded');
  for (const asset of incomplete) gh(['release', 'delete-asset', tag, asset.name]);
  const missing = names.filter(name => !uploaded.has(name));
  if (missing.length) gh(['release', 'upload', tag, ...missing.map(name => 'dist/bundle/' + name)]);
  const current = api('releases/' + release.id);
  for (const name of names) {
    const asset = current.assets.find(item => item.name === name);
    const bytes = readFileSync('dist/bundle/' + name);
    if (asset?.state !== 'uploaded' || !bytes.length || asset.digest !== 'sha256:' + sha256(bytes) ||
        !gh(['api', '-H', 'Accept: application/octet-stream', 'repos/' + repo + '/releases/assets/' + asset.id]).equals(bytes))
      throw new Error(name + ' 与本次构建的文件不一致。');
  }
  if (!current.draft) return current;
  checkFiles(names, current.assets.map(asset => asset.name));
  return api('releases/' + release.id, { draft: false, make_latest: 'false' }, 'PATCH');
}

function assertCurrentBundlePolicy(names) {
  if (names.some(name => name.endsWith('.wpk'))) {
    gh(['release', 'download', 'apps-stable', '--pattern', 'catalog.json', '--output', 'dist/current-app-catalog.json']);
    const key = readAppPublicKey('CORE_APP_PUBLIC_KEY_B64', process.env.CORE_APP_PUBLIC_KEY_B64);
    const keys = [key];
    if (process.env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64)
      keys.push(readAppPublicKey('CORE_APP_PREVIOUS_PUBLIC_KEY_B64', process.env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64));
    const catalog = readAppCatalog(readFileSync('dist/current-app-catalog.json', 'utf8'), keys);
    const available = new Set(catalog.apps.map(entry => entry.manifestSha256));
    const revoked = new Set(catalog.revokedManifestDigests);
    for (const name of names.filter(item => item.endsWith('.wpk'))) {
      const pkg = JSON.parse(readFileSync('dist/bundle/' + name, 'utf8'));
      const digest = sha256(Buffer.from(pkg.manifestText));
      if (revoked.has(digest)) throw new Error(name + ' 已被当前签名应用目录撤销。');
      if (!available.has(digest))
        throw new Error(name + ' 尚未登记在当前签名应用目录。请先运行 Sign app distribution 更新目录，再重跑定期发布。');
    }
  }
  if (names.some(name => name.startsWith('driver-'))) {
    gh(['release', 'download', 'drivers-stable', '--pattern', 'drivers.json', '--output', 'dist/current-driver-catalog.json']);
    const catalog = readDriverCatalog(readFileSync('dist/current-driver-catalog.json', 'utf8'),
      createPublicKey({ key: Buffer.from(process.env.CORE_DRIVER_PUBLIC_KEY_B64, 'base64'), format: 'der', type: 'spki' }));
    const name = names.find(item => item.startsWith('driver-'));
    const digest = sha256(readFileSync('dist/bundle/' + name));
    if (catalog.revokedDigests.includes(digest)) throw new Error(name + ' 已被当前签名驱动目录撤销。');
    if (catalog.driver?.sha256 !== digest)
      throw new Error(name + ' 尚未登记在当前签名驱动目录。请先运行 Sign driver distribution 更新目录，再重跑定期发布。');
  }
  const patName = names.find(name => name.endsWith('.pat'));
  if (patName) {
    gh(['release', 'download', 'os-stable', '--pattern', 'channel.json', '--output', 'dist/current-system-channel.json']);
    const channel = readFileSync('dist/current-system-channel.json', 'utf8');
    const key = createPublicKey({ key: Buffer.from(process.env.SYSTEM_PUBLIC_KEY_B64, 'base64'), format: 'der', type: 'spki' });
    const stable = checkChannel(channel, channel, key);
    const pat = JSON.parse(readFileSync('dist/bundle/' + patName, 'utf8'));
    const candidate = JSON.parse(Buffer.from(JSON.parse(pat.channel).body, 'base64'));
    if (stable.revoked.some(digest => !candidate.revoked.includes(digest)) || stable.revoked.includes(candidate.sha256))
      throw new Error(patName + ' 不符合当前系统撤销策略。');
  }
}

function prepareVersion(version, pkg) {
  const message = '更新 WebKernel 至 v' + version;
  const main = api('commits/main');
  if (main.sha === source && version === pkg.version) return source;
  if (main.sha === source) return commit(kernelPath, { ...pkg, version }, message, source);
  // 重跑时只复用同一次版本提交。
  if (main.parents[0]?.sha === source && main.commit.message === message && main.files.length === 1 &&
      main.files[0].filename === kernelPath &&
      JSON.parse(Buffer.from(api('contents/' + kernelPath + '?ref=' + main.sha).content, 'base64')).version === version)
    return main.sha;
  throw new Error('main 已更新，请从新提交重新运行。');
}

async function finishStable(release, names, body) {
  const tag = release.tag_name;
  const target = release.target_commitish;
  if (api('git/ref/tags/' + tag).object.sha !== target) throw new Error('内核标签与发行提交不一致。');
  await dispatch('kernel-release.yml', tag, target);
  const current = api('releases/' + release.id);
  const zip = 'WebKernel-' + tag + '.zip';
  checkFiles([...names, zip, zip + '.sig'], current.assets.filter(a => a.state === 'uploaded' && a.size).map(a => a.name));
  const main = api('git/ref/heads/main').object.sha;
  const config = JSON.parse(Buffer.from(api('contents/' + configPath + '?ref=' + main).content, 'base64'));
  const before = JSON.stringify(config);
  registerKernel(config, current);
  let head = main;
  if (before !== JSON.stringify(config)) head = commit(configPath, config, '登记 WebKernel ' + tag + ' 正式发布', main);
  const latest = api('releases/latest');
  const freshHead = api('git/ref/heads/main').object.sha;
  const freshConfig = JSON.parse(Buffer.from(api('contents/' + configPath + '?ref=' + freshHead).content, 'base64'));
  registerKernel(freshConfig, current);
  if (latest.id !== current.id && compareVersions(latest.tag_name.slice(1), tag.slice(1)) >= 0)
    throw new Error('已有相同或更新的 Latest 内核发布。');
  api('releases/' + release.id, { body, make_latest: 'true' }, 'PATCH');
  await dispatch('pages.yml', 'main', head);
}

async function main() {
  if (process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('定期发布仅允许 main。');
  const plan = planRelease(api('actions/runs/' + runId).created_at);
  const pkg = read(kernelPath);
  const config = read(configPath);
  const version = plan.monthly && kernelVersion(pkg.version, config);
  const tag = plan.monthly ? 'v' + version : plan.kind + '-' + plan.date;
  const description = ['包含应用 WPK、网站适配包、独立驱动', plan.system && 'WebOS PAT', plan.monthly && 'WebKernel ZIP 和签名']
    .filter(Boolean).join('、') + '。';
  const body = description + '\n\n源码提交 ' + source;
  const releases = gh(['api', '--paginate', 'repos/' + repo + '/releases?per_page=100',
    '--jq', '.[] | {id,tag_name,name}']).toString().trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const found = releases.find(r => r.name === plan.title);
  let release = found && api('releases/' + found.id);
  if (release && !release.draft && release.prerelease === !plan.monthly && release.body?.startsWith(description)) {
    console.log(plan.title + ' 已发布，跳过重复运行。');
    return;
  }
  const pending = plan.monthly ? '内核签名中，完成后将标为 Latest。\n\n源码提交 ' + source : body;
  if (releases.some(r => r.tag_name === tag && r.id !== found?.id) ||
      (release && (release.tag_name !== tag || release.body !== pending || release.prerelease !== !plan.monthly)))
    throw new Error('目标标签或同日发布已被其他构建占用。');
  const names = await collect(plan);
  assertCurrentBundlePolicy(names);
  if (!release) {
    if (api('git/matching-refs/tags/' + tag).some(r => r.ref === 'refs/tags/' + tag))
      throw new Error(tag + ' 已存在，禁止移动标签。');
    const target = plan.monthly ? prepareVersion(version, pkg) : source;
    release = api('releases', {
      name: plan.title, tag_name: tag, target_commitish: target, body: pending, draft: true, prerelease: !plan.monthly,
    });
  }
  release = publishAssets(release, names);
  if (plan.monthly) await finishStable(release, names, body);
  console.log(release.html_url);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
