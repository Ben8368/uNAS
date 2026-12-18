import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { sha256 } from './system/release-audit.mjs';
import {
  datedPublications, distributionRepository as repository, downloadReleaseAsset, listReleases, uploadedAsset,
} from './system/release-metadata.mjs';

const stableTags = { 'catalog.json': 'apps-stable', 'drivers.json': 'drivers-stable', 'channel.json': 'os-stable' };
const [action, tag, ...args] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(tag)) throw new Error('日期 Release 标签无效。');

function readVerified(release, name) {
  const item = uploadedAsset(release, name);
  if (!item) throw new Error(`${release.tag_name} 缺少 ${name}。`);
  const bytes = downloadReleaseAsset(repository, release.tag_name, name);
  if (bytes.length !== item.size || item.digest !== 'sha256:' + sha256(bytes)) {
    throw new Error(`${release.tag_name}/${name} 摘要不一致。`);
  }
  return bytes;
}

if (action === 'baseline') {
  const [name] = args;
  const stable = stableTags[name];
  if (!stable) throw new Error('未知的签名目录。');
  const releases = listReleases(repository).filter(release => !release.draft);
  const dates = datedPublications(releases);
  if (dates.some(release => release.tag_name > tag)) throw new Error('已有更新的日期 Release。');
  const previous = dates.find(release => release.tag_name < tag
    && (name !== 'channel.json' || release.assets.some(asset => asset.name === name)))
    ?? releases.find(release => release.tag_name === stable);
  if (!previous) {
    if (name === 'channel.json') throw new Error('缺少 WebOS 稳定通道基线。');
    writeFileSync('baseline.json', '');
  } else {
    const bytes = readVerified(previous, name);
    writeFileSync('baseline.json', bytes);
    if (name === 'channel.json') {
      const { version } = JSON.parse(Buffer.from(JSON.parse(bytes).body, 'base64'));
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('WebOS 基线版本无效。');
      const base = previous.tag_name === stable
        ? releases.find(release => release.tag_name === 'os-v' + version) : previous;
      if (!base) throw new Error('缺少 WebOS 基线 PAT 的 Release。');
      const pat = readVerified(base, `WebOS-v${version}.pat`);
      if (JSON.parse(pat).channel !== String(bytes)) throw new Error('WebOS 基线 PAT 与通道不一致。');
      writeFileSync('baseline.pat', pat);
    }
  }
} else if (action === 'verify' || action === 'upload') {
  const release = JSON.parse(execFileSync('gh', ['api', `repos/${repository}/releases/tags/${tag}`]));
  const pending = [];
  for (const path of args) {
    const name = basename(path);
    const bytes = readFileSync(path);
    const existing = release.assets.find(asset => asset.name === name);
    if (existing || action === 'verify') {
      if (!readVerified(release, name).equals(bytes)) {
        throw new Error(`${tag}/${name} 已发布且字节不同，请保留原资产并检查构建输入。`);
      }
    } else {
      pending.push({ path, name, bytes });
    }
  }
  for (const { path, name, bytes } of pending) {
    execFileSync('gh', ['release', 'upload', tag, path, '--repo', repository], { stdio: 'inherit' });
    if (!downloadReleaseAsset(repository, tag, name).equals(bytes)) {
      throw new Error(`${tag}/${name} 上传后回读不一致。`);
    }
  }
} else {
  throw new Error('未知的发行资产操作。');
}
