import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUrl, matchNotes, noteId, parseSearchResponse } from '../../drivers/xhs/response.ts';

const notes = Array.from({ length: 6 }, (_, i) => ({
  id: i.toString().padStart(24, 'a'), model_type: 'note',
  note_card: { type: 'normal', cover: { url_default: 'https://img.xhscdn.com/' + i }, display_title: '封面' + i },
}));
const packet = items => ({ status: 200, text: JSON.stringify({ code: 0, success: true, data: { items } }) });
const links = notes.map(({ id }) => [{ url: 'https://www.xiaohongshu.com/search_result/' + id + '?source=test' }, null, null, {}]);

test('按响应顺序核对笔记，保留页面链接，过滤视频、广告、相同封面与重复编号', () => {
  const items = parseSearchResponse(packet([
    { model_type: 'query' },
    { ...notes[4], ad_info: {} },
    { ...notes[5], note_card: { type: 'video' } },
    notes[0], notes[0], { ...notes[5], note_card: notes[0].note_card },
    ...notes.slice(1),
  ]));
  assert.deepEqual(items.map(i => i.title), notes.map(i => i.note_card.display_title));
  const records = [...links].reverse();
  assert.equal(matchNotes(items, records)[0].noteUrl, links[0][0].url);
  assert.deepEqual(matchNotes(items, links.slice(1)).map(i => i.title), ['封面1', '封面2', '封面3', '封面4', '封面5']);
  assert.equal(matchNotes(items, links.slice(2)).length, 4);
  records[4] = [links[1][0], { text: '广告' }, null, {}];
  assert.deepEqual(matchNotes(items, records).map(i => i.title), ['封面0', '封面2', '封面3', '封面4', '封面5']);
});

test('拒绝失败、截断、封面不足和未授权来源，禁止把搜索或用户页面当笔记打开', () => {
  for (const data of [{ status: 403, text: '{}' }, { status: 200, text: '{' }, packet(notes.slice(0, 4)),
    packet([...notes.slice(0, 4), notes[0]]), packet([{ ...notes[0], note_card: { type: 'normal' } }]),
    { status: 200, text: JSON.stringify({ code: 1, data: { items: notes } }) }]) {
    assert.throws(() => parseSearchResponse(data), e => e.adapterId === 'xhs-adapter');
  }
  for (const url of ['https://img.xhscdn.com.invalid/a', 'https://a@img.xhscdn.com/a', 'https://img.xhscdn.com:8080/a', 'data:,x'])
    assert.throws(() => imageUrl(url));
  for (const url of ['https://www.xiaohongshu.com/search_result', 'https://www.xiaohongshu.com/user/profile/' + notes[0].id,
    'https://example.org/explore/' + notes[0].id, 'javascript:void(0)'])
    assert.throws(() => noteId(url));
});
