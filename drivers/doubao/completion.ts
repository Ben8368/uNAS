export type UploadedImage = {
  name: string; identifier: string; key: string; size: number; width: number; height: number;
};

// 与豆包网页版 3.51.1 的 /chat/completion 请求体保持一致；页面更新时按真实抓包同步。
const MODEL_KEY = 'seed-2-2-preview';
const REASONING_EFFORT = '5';
const MODE_ID = '3';
const AGENT_TASK_PARAM = JSON.stringify({
  runtime_type: 1, folder_name: '', device_name: '', workspace: '', local_app_id: '', local_device_id: '',
});
const TASK_INPUT_JSON = JSON.stringify({
  agents_md: { files: [], state: 2 }, schema_version: 1, localConnectors: [], project_context: {},
});
const LOCAL_PERMISSIONS = [
  { permission_name: 'ACCESS_COARSE_LOCATION', status: 3 },
  { permission_name: 'ACCESS_FINE_LOCATION', status: 3 },
  { permission_name: 'ACCESS_BACKGROUND_LOCATION', status: 3 },
];

function localConversationId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return 'local_' + [...bytes].map(byte => String(byte % 10)).join('');
}

function imageFormat(name: string) {
  const extension = /\.([a-zA-Z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase();
  return extension === 'jpg' ? 'jpeg' : extension || 'png';
}

export function completionBody(images: UploadedImage[], prompt: string, token: string) {
  if (!/^LC[A-Za-z0-9]{20}$/.test(token) || !prompt.includes(token)
    || images.length !== 5 || new Set(images.map(image => image.key)).size !== 5) {
    throw new Error('核验编号或五张图片不完整。');
  }
  const id = () => crypto.randomUUID();
  const block = (block_type: number, content: object) => ({
    block_type, content, block_id: id(), parent_id: '', meta_info: [], extra_info: {}, append_fields: [],
  });
  const attachments = images.map(({ key, identifier, name, width, height }) => ({
    type: 1,
    identifier,
    image: {
      name,
      uri: key,
      image_ori: { url: '', width, height, format: imageFormat(name), url_formats: {} },
    },
    parse_state: 1,
    review_state: 1,
    upload_status: 1,
    progress: 100,
    src: '',
  }));
  const now = Date.now();
  const localMessageId = id();
  const generalTaskParam = {
    action: 0,
    thread_local_message_id: [localMessageId],
    project_id: '',
    runtime_type: 1,
    agent_task_param: JSON.parse(AGENT_TASK_PARAM),
    server_do_compare: true,
    task_input_json: TASK_INPUT_JSON,
  };
  const conversationInitOption = { project_id: '', need_ack_conversation: true };
  return {
    client_meta: {
      local_conversation_id: localConversationId(),
      conversation_id: '',
      bot_id: '',
      last_section_id: '',
      local_permissions: LOCAL_PERMISSIONS,
    },
    messages: [{
      local_message_id: localMessageId,
      message_status: 0,
      content_block: [
        block(10052, { attachment_block: { attachments }, pc_event_block: '' }),
        block(10000, {
          text_block: { text: prompt, icon_url: '', icon_url_dark: '', summary: '' },
          pc_event_block: '',
        }),
      ],
    }],
    option: {
      send_message_scene: '',
      create_time_ms: now,
      collect_id: '',
      is_audio: false,
      answer_with_suggest: false,
      agent_mode: 1,
      tts_switch: false,
      need_deep_think: 10001,
      click_clear_context: false,
      from_suggest: false,
      is_regen: false,
      is_replace: false,
      is_from_click_option: false,
      is_from_click_softlink: false,
      disable_sse_cache: false,
      select_text_action: '',
      is_select_text: false,
      resend_for_regen: false,
      scene_type: 0,
      unique_key: id(),
      start_seq: 0,
      need_create_conversation: true,
      conversation_init_option: conversationInitOption,
      conversation_init_ext: {
        agent_task_param: AGENT_TASK_PARAM,
        model_item_key: MODEL_KEY,
        reasoning_effort: REASONING_EFFORT,
        mode_id: MODE_ID,
      },
      regen_query_id: [],
      edit_query_id: [],
      regen_instruction: '',
      no_replace_for_regen: false,
      message_from: 0,
      shared_app_name: '',
      shared_app_id: '',
      sse_recv_event_options: { support_chunk_delta: true },
      support_lazy_fetch_stream: true,
      is_ai_playground: false,
      is_old_user: false,
      general_task_param: generalTaskParam,
      queue_client_state: { queue_enabled: true, queue_is_empty: true, queue_submit_mode: 2 },
      recovery_option: {
        is_recovery: false,
        req_create_time_sec: Math.floor(now / 1000),
        append_sse_event_scene: 0,
      },
      message_storage_type: 0,
      related_deleted_message_ids: {},
      connector_info_list: [],
      model_config: {
        model_item_key: MODEL_KEY,
        model_extra_params: { memory_profile: '256k', total_window_size: '256000' },
        reasoning_effort: 5,
      },
      aggregate_params: {
        mention_skill_list: '[]',
        mention_plugin_list: '[]',
        mention_ext: '[{}]',
        conversation_mode: '',
        mode_id: MODE_ID,
        model_item_key: MODEL_KEY,
        agent_mode: '1',
        reasoning_effort: REASONING_EFFORT,
        provider_id: '',
      },
    },
    user_context: [],
    ext: {
      general_task_param: JSON.stringify(generalTaskParam),
      use_deep_think: '10001',
      agent_mode: '1',
      conversation_init_option: JSON.stringify(conversationInitOption),
      sub_conv_firstmet_type: '1',
      collection_id: '',
      is_finish: '',
      commerce_credit_config_enable: '0',
    },
  };
}

export function completionResult(response: { status: number; type: string; text: string; interrupted?: boolean }) {
  if (response.status !== 200 || !/^text\/event-stream(?:;|$)/i.test(response.type)
    || typeof response.text !== 'string') throw new Error('豆包直发请求失败。');
  let conversationId = '';
  let complete = false;
  for (const frame of response.text.split(/\r?\n\r?\n/)) {
    const lines = frame.split(/\r?\n/);
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    if (!event) continue;
    if (/ERROR|FAIL/.test(event)) return { conversationId, complete: false };
    if (event !== 'SSE_ACK' && event !== 'SSE_REPLY_END') continue;
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    let payload;
    try { payload = JSON.parse(data); } catch { return { conversationId, complete: false }; }
    if (event === 'SSE_ACK') {
      const id = payload?.ack_client_meta?.conversation_id;
      if (typeof id !== 'string' || !/^\d{1,32}$/.test(id) || conversationId && id !== conversationId) {
        throw new Error('无法确认豆包新会话。');
      }
      conversationId = id;
    } else if (payload?.end_type === 1) {
      if (!conversationId) return { conversationId, complete: false };
      complete = true;
    }
  }
  return { conversationId, complete: complete && !response.interrupted };
}