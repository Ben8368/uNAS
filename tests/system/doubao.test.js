import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { imageAction } from '../../kernel/hal/vision.ts';
import { completionBody, completionResult } from '../../drivers/doubao/completion.ts';

const token = 'LC0123456789abcdefghij';
const url = 'https://www.doubao.com/chat/';
const names = Array.from({ length: 5 }, (_, i) => 'image_' + (i + 1) + '.png');
const form = { editor: 'textarea', composer: 'main', attachments: '[data-kind]', mode: 'span',
  modeLabel: '对话', send: 'button', busySelector: 'progress' };

test('五图按卡片顺序核对上传结果，附件异常时不得发请求', async t => {
  const dom = new JSDOM('<main><textarea></textarea><span></span><button>发送</button></main>',
    { url, runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  document.querySelector('span').innerText = '对话';
  document.querySelector('button').getBoundingClientRect = () => ({ width: 30 });
  const states = names.map((fileName, i) => {
    const card = document.createElement('div');
    card.dataset.kind = 'image';
    card.setAttribute('aria-label', fileName);
    const state = { type: 'image', fileName, size: 120, fileKey: 'remote/' + i, localKey: 'local-' + i,
      status: 'Normal', uploadPercent: 100, imageWidth: 360, imageHeight: 300 };
    card.__reactFiber$fixture = { return: { memoizedProps: { attachmentState: state } } };
    document.querySelector('main').append(card);
    return state;
  });
  const run = dom.window.eval('(' + imageAction.toString() + ')');
  let sends = 0;
  dom.window.fetch = () => { sends++; throw new Error('不应发送'); };
  const input = { url, names, form, token };
  const { images } = run('uploads', input);
  input.body = completionBody(images, '核对 ' + token, token);
  assert.throws(() => completionBody(images.slice(1), token, token), /不完整/);
  assert.throws(() => completionBody(images, '其他任务', token), /不完整/);
  for (const patch of [{ fileName: names[1] }, { fileKey: 'remote/1' }, { fileKey: 'blob:local' },
    { fileKey: 'replaced' }, { status: 'Retry' }, { reviewState: 2 }, { uploadPercent: 90 }]) {
    const original = { ...states[0] };
    Object.assign(states[0], patch);
    assert.throws(() => run('request', input));
    delete states[0].reviewState;
    Object.assign(states[0], original);
  }
  states[0].status = 'Uploading';
  assert.equal(run('uploads', input).pending, true);
  assert.throws(() => run('request', input), /仍在上传/);
  states[0].status = 'Normal';
  document.querySelector('textarea').value = '用户草稿';
  assert.throws(() => run('request', input), /草稿/);
  assert.equal(sends, 0);
});

test('流式回执必须是唯一会话并正常结束，断流不能误报完成', () => {
  const ack = 'event: SSE_ACK\r\ndata: {"ack_client_meta":{"conversation_id":"38460667454064642"}}\r\n\r\n';
  const end = 'event: SSE_REPLY_END\ndata: {"end_type":1}\n\n';
  const parse = (text, interrupted = false) => completionResult({ status: 200, type: 'text/event-stream; charset=utf-8', text, interrupted });
  assert.deepEqual(parse(ack + end), { conversationId: '38460667454064642', complete: true });
  for (const text of [ack, ack + 'event: SSE_ERROR\ndata: {}', ack + end.replace(':1', ':2'), end + ack]) {
    assert.equal(parse(text).complete, false);
  }
  assert.equal(parse(ack + end, true).complete, false);
  assert.throws(() => parse(ack + ack.replace('3846', '9823')), /新会话/);
  assert.throws(() => parse(ack.replace('3846', '../')), /新会话/);
});
