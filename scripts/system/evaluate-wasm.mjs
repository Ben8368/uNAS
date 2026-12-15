import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { interruptedStatus } from '../../apps/auto-oai/src/interruption.ts';

const core = fileURLToPath(new URL('../../core/', import.meta.url));
const output = new URL('../../core/target/evaluation/', import.meta.url);
const file = fileURLToPath(new URL('interruption.wasm', output));
await mkdir(output, { recursive: true });
execFileSync('rustc', ['--edition=2021', '--target=wasm32-unknown-unknown', '--crate-type=cdylib',
  '-Copt-level=s', '-Cpanic=abort', '-Cstrip=symbols', 'experiments/interruption.rs', '-o', file], { cwd: core });
const bytes = await readFile(file);
const { module, instance } = await WebAssembly.instantiate(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const { input, memory, classify } = instance.exports;
const buffer = new Uint8Array(memory.buffer, input(), 128);
const values = [null, 'uncertain', 'review', 'failed'];
const encoder = new TextEncoder();
function wasm(phase) {
  const { read, written } = encoder.encodeInto(phase, buffer);
  return read === phase.length ? values[classify(written)] : null;
}
const samples = ['sending', 'reply', 'uploading', 'prepared', '上传5张图片', '填写核验提示词', '检查发送授权',
  '', 'search', 'sendin', 'sending\0', 'reply ', '😃', 'x'.repeat(128)];
for (const phase of samples) assert.equal(wasm(phase), interruptedStatus(phase));
assert.equal(wasm('x'.repeat(129)), null);
buffer.set([0xc0, 0xaf]);
for (const len of [2, 129, -1]) assert.equal(classify(len), 0);
function measure(fn) {
  const iterations = 200000;
  let checksum = 0;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) checksum += fn(samples[i % samples.length]).length;
  return { ms: performance.now() - start, checksum };
}
const times = [[], []];
for (let n = 0; n < 10; n++) {
  const order = n % 2 ? [wasm, interruptedStatus] : [interruptedStatus, wasm];
  const [a, b] = order.map(measure);
  assert.equal(a.checksum, b.checksum);
  if (n > 0) {
    times[n % 2].push(a.ms);
    times[1 - n % 2].push(b.ms);
  }
}
const [typescriptMs, wasmMs] = times.map(series => +series.sort((a, b) => a - b)[4].toFixed(2));
console.log({ node: process.version, bytes: bytes.length, iterations: 200000, typescriptMs, wasmMs });
