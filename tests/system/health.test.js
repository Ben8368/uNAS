import assert from 'node:assert/strict'
import test from 'node:test'
import { healthScore, healthStatus } from '../../system/shell/right-panel/utils.ts'

test('resource status reports missing samples without changing the score categories', () => {
  assert.equal(healthStatus(healthScore(undefined, 40)), '暂无数据')
  assert.equal(healthStatus(healthScore(30, undefined)), '暂无数据')
  assert.equal(healthStatus(healthScore(10, 20)), '资源充足')
  assert.equal(healthStatus(healthScore(30, 40)), '资源可用')
  assert.equal(healthStatus(healthScore(90, 80)), '资源紧张')
})
