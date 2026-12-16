import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageClipboard } from '../../packages/driver-sdk/image-clipboard.ts';

test('应用选择图片顺序和目标，任务隔离，交接失败不能重复粘贴', async () => {
  const controller = new AbortController();
  const a = new ImageClipboard(controller.signal);
  const b = new ImageClipboard(controller.signal);
  const image = { name: 'one.png', type: 'image/png', base64: 'aW1hZ2U=' };
  a.copy(image);
  image.name = 'two.png';
  b.copy(image);
  a.copy(image);
  assert.ok(!JSON.stringify(a).includes(image.base64));
  await assert.rejects(a.paste(3, assert.fail), /数量/);
  await assert.rejects(a.paste(2, async batch => {
    assert.deepEqual(batch.map(file => file.name), ['one.png', 'two.png']);
    await assert.rejects(a.paste(2, assert.fail), /数量/);
    throw Error('目标页未确认');
  }), /目标页未确认/);
  await assert.rejects(a.paste(2, assert.fail), /数量/);
  assert.equal(await b.paste(1, async batch => batch[0].name), 'two.png');
  b.copy(image);
  controller.abort();
  await assert.rejects(b.paste(1, assert.fail), { name: 'AbortError' });
  assert.throws(() => b.copy(image), { name: 'AbortError' });
});
