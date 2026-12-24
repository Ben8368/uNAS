import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { validate as validateDoubao } from '../../drivers/doubao/validate.ts';
import { validate as validateXhs } from '../../drivers/xhs/validate.ts';

test('豆包与小红书适配包只接受已确认的网络接口，不再依赖页面选择器', async () => {
  const doubao = await readFile(new URL('../../drivers/doubao/site-adapter.json', import.meta.url), 'utf8');
  const xhs = await readFile(new URL('../../drivers/xhs/site-adapter.json', import.meta.url), 'utf8');
  const adapter = validateDoubao(doubao, 'doubao-adapter');
  assert.equal(adapter.id, 'doubao-adapter');
  assert.equal(adapter.origin, 'https://www.doubao.com');
  assert.equal(adapter.network.prepare, '/alice/resource/prepare_upload');
  assert.equal(adapter.network.conversation, '/im/conversation/batch_get');
  assert.equal(adapter.network.prepareBody.scene_id, '5');
  assert.equal(validateXhs(xhs, 'xhs-adapter').endpoint, 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes');
  assert.throws(() => validateDoubao(doubao, 'other-adapter'), /网络接口配置无效/);
  assert.throws(() => validateDoubao(doubao.replace('/im/conversation/batch_get', '/im/conversation/other'), 'doubao-adapter'), /网络接口配置无效/);
  assert.throws(() => validateDoubao(doubao.replace('"doubao"', '"xhs"'), 'doubao-adapter'), /网站适配包/);
  assert.throws(() => validateXhs(xhs.replace('"xhs"', '"doubao"'), 'xhs-adapter'), /网站适配包/);
  const legacy = JSON.stringify({ schemaVersion: 1, site: 'doubao', origin: 'https://www.doubao.com',
    operations: { prepare: '/alice/resource/prepare_upload', completion: '/chat/completion', conversation: '/im/conversation/batch_get' } });
  assert.throws(() => validateDoubao(legacy, 'doubao-adapter'), /网络接口配置无效/);
});