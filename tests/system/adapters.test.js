import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validate as xhs } from '../../drivers/xhs/validate.ts';
import { validate as doubao } from '../../drivers/doubao/validate.ts';

test('网络适配配置拒绝替换接口和来源', async () => {
  for (const [site, id, validate, key] of [['xhs', 'xhs-adapter', xhs, 'search'], ['doubao', 'doubao-adapter', doubao, 'prepare']]) {
    const source = await readFile(new URL('../../drivers/' + site + '/site-adapter.json', import.meta.url), 'utf8');
    const data = JSON.parse(source);
    assert.equal(validate(source, id).id, id);
    assert.throws(() => validate(source, 'other'));
    assert.throws(() => validate(JSON.stringify({ ...data, operations: { ...data.operations, [key]: '/other' } }), id));
    assert.throws(() => validate(JSON.stringify({ ...data, origin: 'https://example.org' }), id));
  }
});
