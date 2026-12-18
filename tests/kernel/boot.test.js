import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { advance, applyPatch, installed, inspect, stage } from '../../kernel/loader/image.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const hash = (data) => createHash('sha256').update(data).digest('hex');
function fixture(sequence, overrides = {}, modules = []) {
  const payload = JSON.stringify({ desktop: 'test' + sequence, services: 'worker', theme: 'css', modules });
  const sha256 = hash(payload);
  const body = Buffer.from(
    JSON.stringify({
      type: 'system-image',
      schemaVersion: 1,
      kernelApi: 1,
      version: '1.0.' + sequence,
      sequence,
      issued: Date.now() - 1000,
      expires: Date.now() + 60000,
      sha256,
      revoked: [],
      ...overrides,
    }),
  );
  const channel = JSON.stringify({
    keyId: 'system-v1',
    body: body.toString('base64'),
    signature: sign('RSA-SHA256', body, privateKey).toString('base64'),
  });
  return { channel, sha256, raw: JSON.stringify({ channel, payload }) };
}

test.before(() => {
  globalThis.__SYSTEM_PUBLIC_KEY_B64__ = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
});
test.after(() => {
  delete globalThis.__SYSTEM_PUBLIC_KEY_B64__;
});
test('安装前拒绝篡改、过期、错误 API 和不完整依赖', async () => {
  const first = fixture(1);
  for (const raw of [
    first.raw.replace('test1', 'test2'),
    first.raw.slice(0, -1),
    first.raw.replace('system-v1', 'unknown'),
    fixture(2, { kernelApi: 3 }).raw,
    fixture(2, { expires: Date.now() }).raw,
    fixture(2, { version: '../asset' }).raw,
    fixture(2, {}, [{ id:'task', runtime:'workflow', hostApiVersion:2, capabilities:[],entry:'task.json',dependencies:['missing'] }]).raw,
  ]) {
    await assert.rejects(inspect(raw));
  }
  await assert.rejects(stage({ slots: {} }, first.raw, fixture(2).channel));
});
test('备用槽不覆盖活动镜像，撤销立即生效且不可清除', async () => {
  const state = { slots: {} },
    first = fixture(1),
    second = fixture(2, { kernelApi: 2 });
  await stage(state, first.raw);
  state.active = state.pending;
  delete state.pending;
  await stage(state, second.raw);
  assert.equal(state.pending, 'B');
  assert.equal((await installed(state)).meta.sequence, 1);
  await assert.rejects(stage(state, first.raw));
  await assert.rejects(advance(state, fixture(2, { version: '2.0.0' }).channel));
  await advance(state, fixture(3, { revoked: [first.sha256] }).channel);
  await assert.rejects(installed(state), /撤销/);
  await assert.rejects(advance(state, fixture(4).channel));
  assert.equal((await installed(state, 'B')).meta.sequence, 2);
});

test('系统补丁绑定已验证的基准镜像和目标签名摘要', async () => {
  const base = await inspect(fixture(1).raw);
  const target = fixture(2);
  const data = { schemaVersion: 1, baseSha256: base.meta.sha256, changes: { desktop: 'test2' } };
  assert.equal(await applyPatch(JSON.stringify(data), base, target.channel), target.raw);
  await assert.rejects(applyPatch(JSON.stringify({ ...data, baseSha256: target.sha256 }), base, target.channel), /基准|不匹配/);
  await assert.rejects(applyPatch(JSON.stringify({ ...data, changes: { desktop: 'changed' } }), base, target.channel), /摘要/);
  await assert.rejects(applyPatch(JSON.stringify(data), base, base.channel), /摘要/);
});
