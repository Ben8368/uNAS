import test from 'node:test';
import assert from 'node:assert/strict';
import { readStableReleaseByTag, stableReleaseByTag } from '../../scripts/system/release-metadata.mjs';

test('按完整标签选择稳定发布，忽略其他版本和预发布', () => {
  const release = { tag_name: 'v1.0.3', draft: false, prerelease: false, assets: ['core.wasm'] };
  const releases = [
    { tag_name: 'v1.0.30' },
    { tag_name: 'v1.0.3', draft: true },
    { tag_name: 'v1.0.3', prerelease: true },
    { tag_name: 'os-v1.0.3' },
    release,
  ];
  assert.equal(stableReleaseByTag(releases, 'v1.0.3'), release);
  assert.throws(() => stableReleaseByTag(releases, 'v1.0.2'), /无法唯一找到/);
  assert.throws(() => stableReleaseByTag([...releases, release], 'v1.0.3'), /无法唯一找到/);
  assert.throws(() => stableReleaseByTag(releases, 'os-v1.0.3'), /无效/);
});

test('单标签查询返回 404 时通过分页列表核对，其他错误继续抛出', () => {
  const release = { tag_name: 'v1.0.3', draft: false, prerelease: false };
  const missing = Object.assign(new Error('not found'), { stderr: Buffer.from('gh: Not Found (HTTP 404)') });
  const denied = Object.assign(new Error('denied'), { stderr: Buffer.from('gh: Forbidden (HTTP 403)') });
  const fail = error => () => { throw error; };
  assert.equal(readStableReleaseByTag('example/uNAS', 'v1.0.3', () => [release], fail(missing)), release);
  assert.equal(readStableReleaseByTag('example/uNAS', 'v1.0.3', fail(denied), () => release), release);
  assert.throws(() => readStableReleaseByTag('example/uNAS', 'v1.0.3', () => [], fail(missing)), /无法唯一找到/);
  assert.throws(() => readStableReleaseByTag('example/uNAS', 'v1.0.3', () => [release], fail(denied)), /denied/);
});
