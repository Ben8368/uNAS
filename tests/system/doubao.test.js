import assert from 'node:assert/strict';
import test from 'node:test';
import { completionBody, completionResult } from '../../drivers/doubao/completion.ts';
import { assertVisionReady, prepareChat, sendChat } from '../../drivers/doubao/service.ts';

test('缺少网络协议时禁止上传与发送', async () => {
  const token = 'LC0123456789abcdefghij';
  assert.throws(() => assertVisionReady(), /网络上传尚未启用/);
  await assert.rejects(prepareChat({}, {}, {}, Array(5).fill({}), token, token, new AbortController().signal), /网络上传尚未启用/);
  await assert.rejects(sendChat({}, {}, {}, token, token), /已停止发送/);
  assert.throws(() => completionBody([], token, token), /不完整/);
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
