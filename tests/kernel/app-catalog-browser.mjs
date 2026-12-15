import test from 'node:test';
import { browserSystem } from './browser-system-fixture.mjs';

test('桌面应用中心安装、停用并卸载签名应用', {timeout:120000}, async t => {
  const {frame, center} = await browserSystem(t);
  await center();
  await frame.getByLabel('安装安全中心', {exact:true}).click();
  await frame.getByRole('button', {name:/^(授权并安装|确认安装)$/}).click();
  await frame.getByLabel('安装安全中心', {exact:true}).waitFor({state:'detached'});
  await frame.getByLabel('查看安全中心详情').click();
  await frame.locator('.signed-app-install-state').filter({hasText:/^已安装$/}).waitFor();
  await frame.getByRole('button', {name:'停用', exact:true}).click();
  await frame.locator('.signed-app-install-state').filter({hasText:/^已停用$/}).waitFor();
  await frame.getByRole('button', {name:'卸载', exact:true}).click();
  await frame.getByLabel('安装安全中心', {exact:true}).waitFor();
});
