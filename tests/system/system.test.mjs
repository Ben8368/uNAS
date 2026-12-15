import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { compileSystem, signSystem } from '../../scripts/system/build-system.mjs';
import { checkChannel } from '../../scripts/system/check-channel.mjs';

test('系统镜像只发行压缩产物，通道可独立验签并保留撤销', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const payload = await compileSystem();
  const { pat, channel } = signSystem(payload, privateKey, { version: '1.0.0', sequence: 1 });
  const envelope = JSON.parse(pat);
  assert.equal(envelope.channel, channel);
  const record = JSON.parse(Buffer.from(JSON.parse(channel).body, 'base64'));
  assert.equal(record.sha256, createHash('sha256').update(envelope.payload).digest('hex'));
  assert.deepEqual(Object.keys(JSON.parse(envelope.payload)).sort(), ['desktop', 'modules', 'services', 'theme']);
  assert.match(payload.theme, /data:image\/webp;base64/);
  assert.doesNotMatch(
    envelope.payload,
    /sourceMappingURL|BEGIN [\w ]*PRIVATE KEY|\.tsx\b|WebKernel\/extension|chrome\.scripting/,
  );
  const hash = 'a'.repeat(64);
  const make = (sequence, revoked) =>
    signSystem(payload, privateKey, { version: '1.0.1', sequence, revoked }).channel;
  const next = make(2, [hash]);
  checkChannel(channel, next, publicKey);
  checkChannel(next, next, publicKey);
  assert.throws(() => checkChannel(next, make(3, []), publicKey));
  assert.throws(() => checkChannel(next, channel, publicKey));
  assert.throws(() => checkChannel(next, next.replace('system-v1', 'bad'), publicKey));
  assert.throws(() => make(3, [record.sha256]));
});
