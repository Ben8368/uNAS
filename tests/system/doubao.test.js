import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { visionNetwork } from '../../kernel/hal/vision-network.ts';
import { networkConfig } from '../../drivers/doubao/validate.ts';
import { completionBody, completionResult } from '../../drivers/doubao/completion.ts';

const token = 'LC0123456789abcdefghij';

function withPage(t, handler, pathname = '/chat/') {
  const original = {
    location: globalThis.location, window: globalThis.window, fetch: globalThis.fetch,
    document: globalThis.document, navigator: globalThis.navigator,
  };
  const routerData = {
    loaderData: { chat_layout: { chat_layout: {
      aid: 497858, pc_version: '3.51.1',
      accountInfo: { data: { user_id: '987654321' } },
      launchCore: { web_id: '7721620665224840730' },
      actionBarBriefList: { request: { bot_id: '7338286299411103781' } },
    } } },
  };
  Object.defineProperty(globalThis, 'location', {
    configurable: true, writable: true, value: { origin: 'https://www.doubao.com', protocol: 'https:', pathname },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true, writable: true,
    value: {
      _ROUTER_DATA: routerData,
      localStorage: { getItem: key => key === '__tea_cache_tokens_497858'
        ? JSON.stringify({ web_id: '7722676459299325449', user_unique_id: '7722676459299325449' }) : null },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true, writable: true,
    value: { cookie: 's_v_web_id=verify_fixture_fp; flow_user_country=SG' },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true, value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  globalThis.fetch = handler;
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
  });
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const files = Array.from({ length: 5 }, (_, i) => ({
  name: `image_${i + 1}.png`, type: 'image/png', base64: Buffer.from('img' + i).toString('base64'),
}));

test('豆包五图上传按站点协议准备、签名申请、直传校验并确认，只返回资源标识', async t => {
  const calls = [];
  withPage(t, async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push([method, url]);
    if (url === '/alice/resource/prepare_upload') {
      assert.equal(method, 'POST');
      assert.deepEqual(JSON.parse(init.body), { tenant_id: '5', scene_id: '5', resource_type: 2 });
      return json({ code: 0, data: { service_id: 'svc1', upload_auth_token: {
        access_key: 'AK1', secret_key: 'SK1', session_token: 'STS1', current_time: new Date().toISOString(),
      } } });
    }
    if (url.startsWith('https://www.doubao.com/top/v1?')) {
      const params = new URL(url).searchParams;
      const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
      assert.equal(headers['x-amz-security-token'], 'STS1');
      assert.match(headers['x-amz-date'], /^\d{8}T\d{6}Z$/);
      assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=AK1\/\d{8}\/cn-north-1\/imagex\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[a-f0-9]{64}$/);
      if (params.get('Action') === 'ApplyImageUpload') {
        assert.equal(method, 'GET');
        assert.equal(params.get('Version'), '2018-08-01');
        assert.equal(params.get('ServiceId'), 'svc1');
        assert.equal(params.get('NeedFallback'), 'true');
        assert.equal(params.get('FileExtension'), '.png');
        assert.equal(params.get('FileSize'), '4');
        assert.ok(params.get('s'));
        assert.match(headers.authorization, /SignedHeaders=x-amz-date;x-amz-security-token, /);
        const index = calls.filter(([m, u]) => u.includes('ApplyImageUpload')).length - 1;
        return json({ ResponseMetadata: {}, Result: { UploadAddress: {
          StoreInfos: [{ StoreUri: `obj-${index}.png`, Auth: `tos-auth-${index}` }],
          UploadHosts: ['tos.example'], SessionKey: `sk-${index}`,
        } } });
      }
      assert.equal(params.get('Action'), 'CommitImageUpload');
      assert.equal(method, 'POST');
      assert.equal(params.get('s'), null);
      assert.equal(headers['content-type'], 'application/json');
      assert.match(headers['x-amz-content-sha256'], /^[a-f0-9]{64}$/);
      assert.match(headers.authorization, /SignedHeaders=x-amz-content-sha256;x-amz-date;x-amz-security-token, /);
      const index = calls.filter(([m, u]) => u.includes('CommitImageUpload')).length - 1;
      assert.deepEqual(JSON.parse(init.body), { SessionKey: `sk-${index}` });
      return json({ Result: { Results: [{ Uri: `tos/raw-${index}.png`, UriStatus: 2000 }],
        PluginResult: [{ ImageUri: `tos/image-${index}.jpg` }] } });
    }
    const match = /^https:\/\/tos\.example\/upload\/v1\/obj-(\d)\.png$/.exec(url);
    assert.ok(match, url);
    const index = Number(match[1]);
    const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const expectedCrc = crc32(Buffer.from('img' + index)).toString(16).padStart(8, '0');
    assert.equal(headers['content-crc32'], expectedCrc);
    assert.equal(headers['x-storage-u'], '987654321');
    assert.equal(headers.authorization, `tos-auth-${index}`);
    assert.equal(headers['content-type'], 'application/octet-stream');
    assert.deepEqual(Buffer.from(init.body), Buffer.from('img' + index));
    return json({ code: 2000, data: { crc32: expectedCrc } });
  });
  const result = await visionNetwork('upload', { config: networkConfig, files });
  assert.deepEqual(result, { uris: [0, 1, 2, 3, 4].map(i => `tos/image-${i}.jpg`) });
  assert.equal(calls.length, 16);
});

test('上传协议异常、校验失败或资源重复时停止且不返回临时凭据', async t => {
  for (const scenario of ['prepare', 'apply-error', 'upload-code', 'crc', 'commit-error', 'duplicate']) {
    let call = 0;
    let uploads = 0;
    withPage(t, async (input) => {
      const url = String(input);
      call++;
      if (url === '/alice/resource/prepare_upload') {
        if (scenario === 'prepare') return json({ code: 1, msg: 'denied' });
        return json({ code: 0, data: { service_id: 'svc1', upload_auth_token: { access_key: 'AK1', secret_key: 'SK1', session_token: 'STS1' } } });
      }
      if (url.includes('ApplyImageUpload')) {
        if (scenario === 'apply-error') return json({ ResponseMetadata: { Error: { Code: 'Denied' } } });
        return json({ Result: { UploadAddress: {
          StoreInfos: [{ StoreUri: `obj.png`, Auth: 'auth' }], UploadHosts: ['tos.example'], SessionKey: 'sk',
        } } });
      }
      if (url.startsWith('https://tos.example/')) {
        if (scenario === 'upload-code') return json({ code: 1001 });
        if (scenario === 'crc') return json({ code: 2000, data: { crc32: '00000000' } });
        return json({ code: 2000, data: { crc32: crc32(Buffer.from('img' + (uploads++ % 5))).toString(16).padStart(8, '0') } });
      }
      if (scenario === 'commit-error') return json({ ResponseMetadata: { Error: { Code: 'Denied' } } });
      return json({ Result: { Results: [{ Uri: scenario === 'duplicate' ? 'same.png' : `u-${call}.png`, UriStatus: 2000 }],
        PluginResult: [] } });
    });
    await assert.rejects(visionNetwork('upload', { config: networkConfig, files }), e => !String(e.message).includes('SK1') && !String(e.message).includes('STS1'));
  }
});

test('流式回执必须是唯一会话并正常结束，断流不能误报完成', () => {
  const ack = 'event: SSE_ACK\r\ndata: {"ack_client_meta":{"conversation_id":"38460667454064642"}}\r\n\r\n';
  const end = 'event: SSE_REPLY_END\ndata: {"end_type":1}\n\n';
  const tail = 'event: SSE_REPLY_END\ndata: {"end_type":2}\n\nevent: SSE_REPLY_END\ndata: {"end_type":3}\n\n';
  const parse = (text, interrupted = false) => completionResult({ status: 200, type: 'text/event-stream; charset=utf-8', text, interrupted });
  assert.deepEqual(parse(ack + end), { conversationId: '38460667454064642', complete: true });
  assert.deepEqual(parse(ack + end + tail), { conversationId: '38460667454064642', complete: true });
  for (const text of [ack, ack + 'event: SSE_ERROR\ndata: {}', ack + end.replace(':1', ':2'), end + ack]) {
    assert.equal(parse(text).complete, false);
  }
  assert.equal(parse(ack + end + tail, true).complete, false);
  assert.throws(() => parse(ack + ack.replace('3846', '9832')), /新会话/);
  assert.throws(() => parse(ack.replace('3846', '../')), /新会话/);
});

test('豆包请求与只读会话查询只传递结构化内容并解析文本块', async t => {
  const bodies = [];
  withPage(t, async (input, init = {}) => {
    const url = String(input);
    bodies.push([url, JSON.parse(init.body)]);
    if (url.startsWith('/chat/completion?')) {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Agw-Js-Conv'], 'str');
      return new Response('event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"12345678901234567"}}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    }
    assert.equal(url, '/im/conversation/batch_get');
    return json({ status_code: 0, downlink_body: { batch_get_conv_info_downlink_body: { conversation_info_list: [{
      conversation_id: '12345678901234567', messages: [
        { message_id: 'm1', user_type: 1, create_time: '100', content_blocks_v2: [
          { block_type: 10000, content: { text_block: { text: '用户提问' } } }] },
        { message_id: 'm2', user_type: 2, create_time: '200', content_blocks_v2: [
          { block_type: 10000, parent_id: 'p', content: { text_block: { text: '子块' } } },
          { block_type: 10000, content: { text_block: { text: '回答一' } } },
          { block_type: 10000, content: { text_block: { text: '回答二' } } }] },
        { message_id: 'm3', user_type: 2, create_time: '300',
          content: JSON.stringify({ multi_reference: {}, text: '回答三', text_tags: [] }) },
      ] }] } } });
  });
  const body = { task: token, client_meta: {}, messages: [] };
  const reply = await visionNetwork('request', { config: networkConfig, body });
  assert.deepEqual(reply, {
    status: 200, type: 'text/event-stream; charset=utf-8',
    text: 'event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"12345678901234567"}}\n\n', interrupted: false,
  });
  const read = await visionNetwork('read', { config: networkConfig, conversationId: '12345678901234567' });
  assert.deepEqual(read, { messages: [
    { id: 'm1', role: 1, text: '用户提问', created: 100 },
    { id: 'm2', role: 2, text: '回答一\n回答二', created: 200 },
    { id: 'm3', role: 2, text: '回答三', created: 300 },
  ] });
  const completionUrl = new URL(bodies[0][0], 'https://www.doubao.com');
  assert.equal(completionUrl.pathname, '/chat/completion');
  assert.equal(completionUrl.searchParams.get('aid'), '497858');
  assert.equal(completionUrl.searchParams.get('real_aid'), '497858');
  assert.equal(completionUrl.searchParams.get('device_id'), '7721620665224840730');
  assert.equal(completionUrl.searchParams.get('pc_version'), '3.51.1');
  assert.equal(completionUrl.searchParams.get('doubao_pc_version'), '3.51.1');
  assert.equal(completionUrl.searchParams.get('fp'), 'verify_fixture_fp');
  assert.equal(completionUrl.searchParams.get('region'), 'SG');
  assert.equal(completionUrl.searchParams.get('sys_region'), 'SG');
  assert.equal(completionUrl.searchParams.get('tea_uuid'), '7722676459299325449');
  assert.equal(completionUrl.searchParams.get('web_id'), '7722676459299325449');
  assert.equal(completionUrl.searchParams.get('version_code'), '20800');
  assert.match(completionUrl.searchParams.get('web_tab_id'), /^[a-f0-9-]{36}$/);
  assert.ok(completionUrl.searchParams.get('tz_name'));
  assert.equal(completionUrl.searchParams.get('os'), 'windows');
  assert.equal(bodies[0][1].task, token);
  assert.equal(bodies[0][1].client_meta.bot_id, '7338286299411103781');
  assert.deepEqual(bodies[1][1].uplink_body.batch_get_conv_info_uplink_body.conversation_id, ['12345678901234567']);
  assert.equal(bodies[1][1].cmd, 1111);
  assert.equal(bodies[1][1].channel, 2);
  assert.match(bodies[1][1].sequence_id, /^[a-f0-9-]{36}$/);
});

test('请求只允许任务页面，错误状态不暴露会话内容', async t => {
  withPage(t, async () => json({ status_code: 712012001, status_desc: '登录校验不合法' }));
  await assert.rejects(visionNetwork('read', { config: networkConfig, conversationId: '12345678901234567' }), /会话读取失败 \(712012001\)/);
  await assert.rejects(visionNetwork('delete', { config: networkConfig }), /未允许/);
  await assert.rejects(visionNetwork('read', { config: networkConfig, conversationId: '../x' }), /会话编号无效/);
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { origin: 'https://www.doubao.com', protocol: 'https:', pathname: '/chat/123' } });
  await assert.rejects(visionNetwork('upload', { config: networkConfig, files: files.slice(0, 4) }), /五张/);
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { origin: 'https://www.doubao.com', protocol: 'https:', pathname: '/' } });
  await assert.rejects(visionNetwork('read', { config: networkConfig, conversationId: '1' }), /任务页面已变化/);
});

// completionBody 要求五张唯一上传结果与任务编号，并按站点当前协议组装请求体。
test('发送内容要求五张唯一图片和任务编号', () => {
  const images = files.map((file, i) => ({ name: file.name, identifier: 'id-' + i, key: 'key-' + i, size: 4, width: 10, height: 10 }));
  const body = completionBody(images, '核对 ' + token, token);
  assert.equal(body.messages[0].content_block[0].content.attachment_block.attachments.length, 5);
  const attachment = body.messages[0].content_block[0].content.attachment_block.attachments[0];
  assert.equal(attachment.type, 1);
  assert.equal(attachment.identifier, 'id-0');
  assert.deepEqual(attachment.image, {
    name: 'image_1.png', uri: 'key-0', image_ori: { url: '', width: 10, height: 10, format: 'png', url_formats: {} },
  });
  assert.equal(attachment.parse_state, 1);
  assert.equal(attachment.review_state, 1);
  assert.equal(attachment.upload_status, 1);
  assert.equal(attachment.progress, 100);
  assert.equal(body.messages[0].content_block[0].content.pc_event_block, '');
  assert.equal(body.messages[0].content_block[1].content.pc_event_block, '');
  assert.deepEqual(body.messages[0].content_block[1].meta_info, []);
  assert.equal(body.client_meta.bot_id, '');
  assert.equal('last_message_index' in body.client_meta, false);
  assert.equal(body.option.agent_mode, 1);
  assert.equal(body.option.need_deep_think, 10001);
  assert.equal(body.option.conversation_init_ext.model_item_key, 'seed-2-2-preview');
  assert.equal(body.option.conversation_init_ext.reasoning_effort, '5');
  assert.equal(body.option.conversation_init_ext.mode_id, '3');
  assert.equal(body.option.model_config.reasoning_effort, 5);
  assert.equal(body.option.general_task_param.thread_local_message_id[0], body.messages[0].local_message_id);
  assert.equal(JSON.parse(body.ext.general_task_param).thread_local_message_id[0], body.messages[0].local_message_id);
  assert.match(body.client_meta.local_conversation_id, /^local_\d{16}$/);
  assert.throws(() => completionBody(images.slice(1), token, token), /不完整/);
  assert.throws(() => completionBody(images, '其他任务', token), /不完整/);
  assert.throws(() => completionBody([...images.slice(0, 4), { ...images[4], key: 'key-0' }], token, token), /不完整/);
});