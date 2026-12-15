import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { copyKernelFixture } from "./copy-kernel-fixture.mjs";
import { assertCoreReady } from "../../kernel/loader/core-client";
import { getCorePrompt, parseCoreReply } from "../../apps/auto-oai/src/core";
import { generateTypes } from "../../scripts/kernel/syscall-types.mjs";

const webos = fileURLToPath(new URL('../../', import.meta.url));

test("SDK 3 类型与内核调用表一致，旧用户态无 SDK 3 时保留兼容", async () => {
  const sdk = join(webos, "sdk");
  const source = await readFile(join(sdk, "syscall.js"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (source === undefined) return;
  assert.match(source, /version: 1, input/);
  assert.equal((await readFile(join(sdk, "syscall.d.ts"), "utf8")).replaceAll("\r\n", "\n"), generateTypes());
});

test("MV3 verifies and runs the signed Core Wasm through the public runtime contract", async t => {
  const tmp = await mkdtemp(join(tmpdir(), "webos-runtime-contract-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const release = join(tmp, "core-release");
  const kernel = join(tmp, "kernel-release");
  const wasmFile = "core/target/wasm32-unknown-unknown/release/webos.wasm";
  for (const name of ["scripts/system/build-runtime.mjs", "core/Cargo.toml", "registry/runtime-config.json", wasmFile]) {
    const destination = join(release, name);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(webos, name), destination);
  }
  await mkdir(kernel);
  await copyKernelFixture(kernel);
  const json = async path => JSON.parse(await readFile(path, "utf8"));
  const { artifactName, version } = await json("kernel/package.json");
  const config = await json(join(release, "registry/runtime-config.json"));
  const cargo = await readFile(join(release, "core/Cargo.toml"), "utf8");
  const coreVersion = cargo.match(/^version\s*=\s*"([\d.]+)"/m)[1];
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fixtureSigner = generateKeyPairSync('rsa',{modulusLength:2048});
  const publicKeyB64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const privateKeyB64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
  const eventPath = join(tmp, "release.json");
  const releasedAt = new Date(Date.now() - 60_000).toISOString();
  const writeEvent = tag => writeFile(eventPath, JSON.stringify({
    action: "published",
    release: { id: 42, draft: false, prerelease: false, tag_name: tag, published_at: releasedAt },
  }));
  await writeEvent(`core-v${coreVersion}`);
  execFileSync(process.execPath, ["scripts/system/build-runtime.mjs"], {
    cwd: release,
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "Ben8368/uNAS",
      GITHUB_EVENT_PATH: eventPath,
      CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64: privateKeyB64,
    },
  });
  await writeEvent(`v${version}`);
  execFileSync(process.execPath, ["scripts/kernel/build.mjs", "--release"], {
    cwd: kernel,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: "release",
      GITHUB_SHA: '1'.repeat(40),
      GITHUB_EVENT_PATH: eventPath,
      BUILD_SIGNING_PRIVATE_KEY_B64: Buffer.from(fixtureSigner.privateKey.export({format:'pem',type:'pkcs8'})).toString('base64'),
      CORE_RUNTIME_PUBLIC_KEY_B64: publicKeyB64,
      CHROME_EXTENSION_PUBLIC_KEY_B64: generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),
      SYSTEM_PUBLIC_KEY_B64: generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),
      CORE_APP_PUBLIC_KEY_B64: generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),
    },
  });

  globalThis.__CORE_RUNTIME_PUBLIC_KEY_B64__ = publicKeyB64;
  globalThis.__BUILD_SIGNING_PUBLIC_KEY_B64__ = fixtureSigner.publicKey.export({type:'spki',format:'der'}).toString('base64');
  const metaUrl = "chrome-extension://fixture/build-meta.json";
  globalThis.chrome = {
    runtime: { getManifest: () => ({ version }), getURL: () => metaUrl },
  };
  t.after(() => {
    delete globalThis.chrome;
    delete globalThis.__CORE_RUNTIME_PUBLIC_KEY_B64__;
    delete globalThis.__BUILD_SIGNING_PUBLIC_KEY_B64__;
  });

  const root = `https://ben8368.github.io/uNAS/releases/download/v${coreVersion}`;
  const configUrl = "https://ben8368.github.io/uNAS/runtime-config.json";
  const files = new Map([[metaUrl, await readFile(join(kernel, "dist", artifactName, "build-meta.json"))]]);
  for (const asset of ["core.wasm", "runtime-manifest.json", "runtime-manifest.sig"]) {
    files.set(`${root}/${asset}`, await readFile(join(release, "dist", asset)));
  }
  const metadata = JSON.parse(files.get(metaUrl));
  const releaseBuildIds = { ...config.releaseBuildIds, [version]: metadata.buildId };
  const activeConfig = {
    ...config,
    latestCoreVersion: coreVersion,
    releaseWindows: { ...config.releaseWindows, [version]: releasedAt },
    releaseBuildIds,
  };
  let networkDown = false;
  let untrustedAsset;
  let corruptSignature = true;
  let corruptWasm = false;
  let assetRequests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url === configUrl) {
      if (networkDown) throw new TypeError("network unavailable");
      return Response.json(activeConfig);
    }
    assert.ok(files.has(url), `Unexpected request for ${url}`);
    if (url.startsWith(root + "/")) assetRequests++;
    const bytes = url.endsWith(".sig") && corruptSignature
      ? Buffer.from("bad-signature")
      : Buffer.from(files.get(url));
    if (url.endsWith(".wasm") && corruptWasm) bytes[bytes.length - 1] ^= 1;
    const response = new Response(bytes);
    const asset = url.startsWith(`${root}/`) && url.split("/").at(-1);
    Object.defineProperty(response, "url", { value: asset && asset === untrustedAsset ? `https://example.test/${asset}` : url });
    return response;
  });

  untrustedAsset = "runtime-manifest.json";
  await assert.rejects(assertCoreReady(), /运行清单下载失败或来源无效/);
  untrustedAsset = "runtime-manifest.sig";
  await assert.rejects(assertCoreReady(), /运行清单签名下载失败或来源无效/);
  untrustedAsset = undefined;
  await assert.rejects(assertCoreReady(), /签名无效/);
  corruptSignature = false;
  const manifestUrl = `${root}/runtime-manifest.json`;
  const signatureUrl = `${root}/runtime-manifest.sig`;
  const original = files.get(manifestUrl);
  const signature = files.get(signatureUrl);
  function signWithUrl(url) {
    const manifest = JSON.parse(original);
    manifest.wasm.url = url;
    const bytes = Buffer.from(JSON.stringify(manifest));
    files.set(manifestUrl, bytes);
    files.set(signatureUrl, sign("RSA-SHA256", bytes, privateKey).toString("base64"));
  }
  signWithUrl(`${root}/other.wasm`);
  await assert.rejects(assertCoreReady(), /清单内容无效/);
  signWithUrl(`${root}/core.wasm`);
  untrustedAsset = "core.wasm";
  await assert.rejects(assertCoreReady(), /Wasm 下载来源无效/);
  files.set(manifestUrl, original);
  files.set(signatureUrl, signature);
  untrustedAsset = undefined;
  corruptWasm = true;
  await assert.rejects(assertCoreReady(), /SHA-256 校验失败/);
  corruptWasm = false;
  const pinned = await assertCoreReady();
  corruptSignature = true;
  await assert.rejects(assertCoreReady(pinned), /签名无效/);
  corruptSignature = false;

  const token = "LC01234567890123456789";
  assert.ok((await getCorePrompt("上海", token)).includes(`END_${token}`));
  activeConfig.releaseBuildIds = { [version]: "github-release-43" };
  const requestsBeforeRejection = assetRequests;
  await assert.rejects(getCorePrompt("上海", token, pinned), /发布构建 ID 未登记或不匹配/);
  assert.equal(assetRequests, requestsBeforeRejection);
  activeConfig.releaseBuildIds = releaseBuildIds;
  const images = [5, 4, 3, 2, 1].map(index => ({
    index, result: "无法确定", confidence: "低", reason: "待核验",
  }));
  const reply = JSON.stringify({ task: token, images });
  assert.deepEqual(await parseCoreReply(`${reply}\nEND_${token}`, token), images.toReversed());
  assert.equal(await parseCoreReply(reply, token), null);
  activeConfig.latestCoreVersion = '99.0.0';
  assert.deepEqual(await assertCoreReady(pinned), pinned);
  assert.ok((await getCorePrompt("上海", token, pinned)).includes(`END_${token}`));
  assert.deepEqual(await parseCoreReply(`${reply}\nEND_${token}`, token, pinned), images.toReversed());
  await assert.rejects(assertCoreReady({ ...pinned, wasmHash: '0'.repeat(64) }), /摘要/);
  activeConfig.minimumCoreVersion = '99.0.0';
  await assert.rejects(assertCoreReady(pinned), /过旧/);
  activeConfig.latestCoreVersion = coreVersion;
  activeConfig.minimumCoreVersion = config.minimumCoreVersion;
  networkDown = true;
  await assert.rejects(assertCoreReady(), /无法从 GitHub 读取/);
  networkDown = false;
  activeConfig.revokedBuildIds = [...activeConfig.revokedBuildIds, metadata.buildId];
  await assert.rejects(assertCoreReady(), /授权已撤销/);
  t.mock.method(Date, "now", () => Date.parse(metadata.expiresAt));
  await assert.rejects(assertCoreReady(), /到期/);
});
