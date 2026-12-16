import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { driverFor, resolveDriver, selectedDriver, optionalDrivers } from '../../packages/driver-sdk/resolve.ts';

test('驱动按声明依赖和能力唯一解析，拒绝歧义、未实现或越权调用', () => {
  const service = { run: () => 'ok' };
  const cap = 'notes.read.v2';
  const one = { id: 'one', provides: [cap, 'demo.v1'], services: { [cap]: service, 'demo.v1': {} } };
  const two = { ...one, id: 'two' };
  const registry = [two, one];
  assert.equal(resolveDriver(registry, ['one'], cap).service.run(), 'ok');
  assert.equal(resolveDriver(registry, ['two'], 'demo.v1').id, 'two');
  assert.throws(() => resolveDriver(registry, ['one', 'two'], cap));
  assert.throws(() => resolveDriver(registry, [], cap));
  assert.throws(() => resolveDriver(registry, ['one'], 'notes.read.v1'));
  assert.throws(() => resolveDriver([{ ...one, services: Object.create(one.services) }], ['one'], cap));
  assert.throws(() => driverFor('fetcher', 'images.search.v1'));
});

test('组装后的驱动只接受本站点的包、来源和选择器', async () => {
  assert.throws(() => driverFor('location-check', 'images.search.v1'));
  assert.throws(() => optionalDrivers('fetcher', 'images.search.v1'));
  assert.throws(() => selectedDriver('location-check', 'images.search.v1', 'doubao-adapter'));
  const search = selectedDriver('location-check', 'images.search.v1', 'xhs-adapter');
  const vision = selectedDriver('location-check', 'ai.vision.v1', 'doubao-adapter');
  const paste = selectedDriver('location-check', 'images.paste.v1', vision.id);
  assert.equal(paste.id, vision.id);
  assert.equal(typeof paste.service.pasteImages, 'function');
  assert.throws(() => driverFor('fetcher', 'images.paste.v1'));
  for (const [driver, other, folder] of [[search, vision, 'xhs'], [vision, search, 'doubao']]) {
    const source = await readFile(new URL(`../../drivers/${folder}/site-adapter.json`, import.meta.url), 'utf8');
    const data = JSON.parse(source);
    assert.equal(driver.validate(source, driver.id).id, driver.id);
    assert.throws(() => driver.validate(source, other.id));
    assert.throws(() => other.validate(source, other.id));
    for (const patch of [{ origin: data.origin + '.invalid' }, { operations: {} }, { schemaVersion: 2 }]) {
      assert.throws(() => driver.validate(JSON.stringify({ ...data, ...patch }), driver.id));
    }
  }
});
