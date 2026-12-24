import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { imageUrl, noteId, parseSearchResponse, coversFromResponse, searchEndpoint } from '../../drivers/xhs/response.ts';
import { validate } from '../../drivers/xhs/validate.ts';

const notes = Array.from({ length: 6 }, (_, i) => ({
  id: i.toString().padStart(24, 'a'), model_type: 'note',
  note_card: { type: 'normal', cover: { url_default: 'https://img.xhscdn.com/' + i }, display_title: '封面' + i },
}));
const packet = items => ({ status: 200, text: JSON.stringify({ code: 0, success: true, data: { items } }) });

test('按响应顺序核对笔记，从接口结果构造公开链接并过滤视频、广告、相同封面与重复编号', () => {
  const items = parseSearchResponse(packet([
    { model_type: 'query' },
    { ...notes[4], ad_info: {} },
    { ...notes[5], note_card: { type: 'video' } },
    notes[0], notes[0], { ...notes[5], note_card: notes[0].note_card },
    ...notes.slice(1),
  ]));
  assert.deepEqual(items.map(item => item.title), notes.map(note => note.note_card.display_title));
  assert.deepEqual(items.map(item => item.id), notes.map(note => note.id));
  assert.deepEqual(coversFromResponse(items), notes.slice(0, 5).map((note, i) => ({
    url: 'https://img.xhscdn.com/' + i, noteUrl: 'https://www.xiaohongshu.com/explore/' + note.id, title: '封面' + i,
  })));
  assert.equal(items[0].noteUrl, 'https://www.xiaohongshu.com/explore/' + notes[0].id);
});

test('按真实登录响应解析热词和视频项，补充图片列表封面回退并把 HTTP 封面转为 HTTPS', () => {
  const coverUrl = i => 'http://sns-webpic-qc.xhscdn.com/202612241704/hash/cover' + i + '!nc_n_webp_mw_1';
  const realNotes = Array.from({ length: 6 }, (_, i) => ({
    id: (i + 1).toString(16).padStart(24, 'b'), model_type: 'note', xsec_token: 'token-' + i,
    note_card: {
      type: 'normal', display_title: '真实封面' + i,
      user: { nick_name: '作者', user_id: 'u' + i, avatar: 'https://sns-avatar-qc.xhscdn.com/avatar/' + i + '.jpg' },
      interact_info: { liked: false, liked_count: '1', collected: false, collected_count: '2', comment_count: '3', shared_count: '4' },
      cover: { url_default: coverUrl(i), url_pre: 'http://sns-webpic-qc.xhscdn.com/pre/' + i, height: 3508, width: 3508 },
      image_list: [{ height: 3508, width: 3508, info_list: [{ image_scene: 'WB_DFT', url: coverUrl(i) }, { image_scene: 'WB_PRV', url: 'http://sns-webpic-qc.xhscdn.com/prv/' + i }] }],
      corner_tag_info: [{ type: 'publish_time', text: '10-04' }],
    },
  }));
  const parsed = parseSearchResponse(packet([
    { id: 'hot', model_type: 'hot_query', hot_query: { queries: [{ name: 'coffee' }] } },
    { ...realNotes[5], note_card: { ...realNotes[5].note_card, type: 'video' } },
    ...realNotes,
  ]));
  assert.deepEqual(parsed.map(item => item.id), realNotes.map(note => note.id));
  assert.deepEqual(parsed.map(item => item.title), realNotes.map(note => note.note_card.display_title));
  assert.ok(parsed.every(item => item.url.startsWith('https://sns-webpic-qc.xhscdn.com/')));
  assert.equal(parsed[0].url, 'https://sns-webpic-qc.xhscdn.com/202612241704/hash/cover0!nc_n_webp_mw_1');
  assert.equal(coversFromResponse(parsed).length, 5);
});

test('封面缺少 url_default 时回退到 image_list 的 WB_DFT 图片地址', () => {
  const fallback = Array.from({ length: 5 }, (_, i) => ({
    id: (i + 1).toString(16).padStart(24, 'c'), model_type: 'note',
    note_card: { type: 'normal', display_title: '回退' + i, cover: { height: 100, width: 100 },
      image_list: [{ height: 100, width: 100, info_list: [{ image_scene: 'WB_DFT', url: 'http://sns-webpic-qc.xhscdn.com/fallback/' + i }] }] },
  }));
  const parsed = parseSearchResponse(packet(fallback));
  assert.deepEqual(parsed.map(item => item.url), fallback.map((_, i) => 'https://sns-webpic-qc.xhscdn.com/fallback/' + i));
});

test('拒绝失败、截断、封面不足和未授权来源，禁止把搜索或用户页面当笔记打开', () => {
  for (const data of [{ status: 403, text: '{}' }, { status: 200, text: '{' }, packet(notes.slice(0, 4)),
    packet([...notes.slice(0, 4), { ...notes[4], note_card: { ...notes[4].note_card, cover: { url_default: 'https://img.xhscdn.com/0' } } }]),
    packet([{ ...notes[0], note_card: { type: 'normal' } }]),
    { status: 200, text: JSON.stringify({ code: 1, data: { items: notes } }) }]) {
    assert.throws(() => parseSearchResponse(data), e => e.adapterId === 'xhs-adapter');
  }
  for (const url of ['https://img.xhscdn.com.invalid/a', 'https://a@img.xhscdn.com/a', 'https://img.xhscdn.com:8080/a', 'data:,x'])
    assert.throws(() => imageUrl(url));
  for (const url of ['https://www.xiaohongshu.com/search_result', 'https://www.xiaohongshu.com/user/profile/' + notes[0].id,
    'https://example.org/explore/' + notes[0].id, 'javascript:void(0)'])
    assert.throws(() => noteId(url));
});

test('搜索适配包只接受已确认的搜索响应接口，不再配置页面选择器', async () => {
  const source = await readFile(new URL('../../drivers/xhs/site-adapter.json', import.meta.url), 'utf8');
  assert.deepEqual(validate(source, 'xhs-adapter'), { id: 'xhs-adapter', origin: 'https://www.xiaohongshu.com', endpoint: searchEndpoint });
  assert.throws(() => validate(source, 'other-adapter'), /搜索接口无效/);
  for (const replacement of ['https://evil.example/api/sns/web/v2/search/notes', 'https://so.xiaohongshu.com/api/other',
    'https://so.xiaohongshu.com/api/sns/web/v2/search/notes?x=1']) {
    assert.throws(() => validate(source.replace(searchEndpoint, replacement), 'xhs-adapter'), /搜索接口无效/);
  }
  assert.throws(() => validate(JSON.stringify({ schemaVersion: 1, site: 'xhs', origin: 'https://www.xiaohongshu.com',
    operations: { readSearchCovers: { card: 'section', cover: 'img' } } }), 'xhs-adapter'), /搜索接口无效/);
});