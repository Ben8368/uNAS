export type UploadedImage = {
  name: string; identifier: string; key: string; size: number; width: number; height: number;
};

export function completionBody(images: UploadedImage[], prompt: string, token: string) {
  if (!/^LC[A-Za-z0-9]{20}$/.test(token) || !prompt.includes(token)
    || images.length !== 5 || new Set(images.map(image => image.key)).size !== 5) {
    throw new Error('核验编号或五张图片不完整。');
  }
  const id = () => crypto.randomUUID();
  const block = (block_type: number, content: object) => ({
    block_type, content, block_id: id(), parent_id: '', meta_info: {}, extra_info: {}, append_fields: {},
  });
  const attachments = images.map(({ key, identifier, name, size, width, height }) => ({
    type: 1, identifier, name, size, image: { key, image_ori: { width, height } },
  }));
  return {
    client_meta: {
      local_conversation_id: 'local_' + Date.now(), conversation_id: '', bot_id: '',
      last_section_id: '', last_message_index: {}, local_permissions: [],
    },
    messages: [{
      local_message_id: id(), message_status: 0,
      content_block: [
        block(10052, { attachment_block: { attachments } }),
        block(10000, { text_block: { text: prompt, icon_url: '', icon_url_dark: '', summary: '' } }),
      ],
    }],
    option: {
      send_message_scene: '', create_time_ms: Date.now(), collect_id: '', is_audio: false,
      answer_with_suggest: false, agent_mode: 2, tts_switch: false, need_deep_think: 0,
      click_clear_context: false, from_suggest: false, is_regen: false, is_replace: false,
      is_from_click_option: false, is_from_click_softlink: false, disable_sse_cache: false,
      select_text_action: '', is_select_text: false, resend_for_regen: false, scene_type: 0,
      unique_key: id(), start_seq: 0, need_create_conversation: true,
      conversation_init_option: { need_ack_conversation: true },
      conversation_init_ext: { model_item_key: '', reasoning_effort: '', mode_id: '1' }, regen_query_id: [],
    },
    user_context: [],
    ext: {
      agent_mode: '2', use_deep_think: '0', sub_conv_firstmet_type: '', general_task_param: '',
      collection_id: '', is_finish: '', conversation_init_option: '', commerce_credit_config_enable: '',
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
    } else {
      if (!conversationId || payload?.end_type !== 1) return { conversationId, complete: false };
      complete = true;
    }
  }
  return { conversationId, complete: complete && !response.interrupted };
}
