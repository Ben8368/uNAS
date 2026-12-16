import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSystem } from './browser-system-fixture.mjs';

test('签名应用的核验队列在桌面重启后保留', {timeout:120000}, async t => {
  const {page, frame, center} = await browserSystem(t);
  await center();
  for (const name of ['AutoOAI']) {
    await frame.getByLabel('安装' + name, {exact:true}).click();
    await frame.getByRole('button', {name:/^(授权并安装|确认安装)$/}).click();
    await frame.getByLabel('安装' + name, {exact:true}).waitFor({state:'detached'});
  }
  await frame.locator('#desktop-location-check').click();
  await frame.getByLabel(/或粘贴地点/).fill('本地测试地点');
  const app = frame.locator('.auto-oai-app');
  assert.deepEqual(await app.locator('nav button').allTextContents(), ['物料准备', '成品生产']);
  await app.getByLabel('附加要求').fill('夜景');
  await app.getByRole('button', { name: '成品生产' }).click();
  assert.equal(await app.locator('section').innerText(), '');
  await app.getByRole('button', { name: '物料准备' }).click();
  assert.equal(await app.getByLabel('附加要求').inputValue(), '夜景');
  assert.equal(await app.getByLabel('物料来源').inputValue(), '');
  assert.equal(await app.getByLabel('AI 筛选').inputValue(), '');
  await frame.getByText('加入队列').click();
  await frame.getByText(/本地测试地点 · 待处理/).waitFor();
  await page.reload();
  await frame.locator('#desktop-location-check').click();
  await frame.getByText(/本地测试地点 · 待处理/).waitFor();
});
