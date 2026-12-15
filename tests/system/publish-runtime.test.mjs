import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { publishRuntime } from "../../scripts/system/publish-runtime.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

test("Core 签名清单使用发行站点及运行配置的最低版本", async t => {
  const root = await mkdtemp(join(tmpdir(), "core-build-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scriptDir = join(root, "scripts/system");
  const releaseDir = join(root, "core", "target", "wasm32-unknown-unknown", "release");
  const eventPath = join(root, "event.json");
  await Promise.all([mkdir(scriptDir, { recursive: true }), mkdir(releaseDir, { recursive: true }), mkdir(join(root, "registry"))]);
  await Promise.all([
    copyFile(new URL("../../scripts/system/build-runtime.mjs", import.meta.url), join(scriptDir, "build-runtime.mjs")),
    writeFile(join(root, "core/Cargo.toml"), '[package]\nversion = "1.0.1"\n'),
    writeFile(join(releaseDir, "webos.wasm"), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])),
    writeFile(eventPath, JSON.stringify({
      action: "published",
      release: { draft: false, prerelease: false, tag_name: "core-v1.0.1", published_at: "2026-12-11T00:00:00Z" },
    })),
  ]);
  const build = () => execFileSync(process.execPath, [join(scriptDir, "build-runtime.mjs")], {
    stdio: "pipe",
    env: {
      ...process.env,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: "Example/uNAS",
      CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
    },
  });
  const configure = minimumExtensionVersion => writeFile(join(root, "registry/runtime-config.json"),
    JSON.stringify({ schemaVersion: 2, minimumExtensionVersion }));
  await configure("invalid");
  assert.throws(build, /最低扩展版本/);
  for (const minimum of ["0.0.1", "1.0.0"]) {
    await configure(minimum);
    build();
    const manifest = await readFile(join(root, "dist", "runtime-manifest.json"));
    const signature = await readFile(join(root, "dist", "runtime-manifest.sig"), "ascii");
    assert.ok(verify("RSA-SHA256", manifest, publicKey, Buffer.from(signature.trim(), "base64")));
    const fields = JSON.parse(manifest);
    assert.equal(fields.tagName, "v1.0.1");
    assert.equal(fields.wasm.url, "https://example.github.io/uNAS/releases/download/v1.0.1/core.wasm");
    assert.equal(fields.minimumExtensionVersion, minimum);
  }
  const event = JSON.parse(await readFile(eventPath, "utf8"));
  event.release.tag_name = "v1.0.1";
  await writeFile(eventPath, JSON.stringify(event));
  assert.throws(build, /core-vMAJOR/);
});

async function fixture(t) {
  const dist = await mkdtemp(join(tmpdir(), "core-release-test-"));
  t.after(() => rm(dist, { recursive: true, force: true }));
  const wasm = Buffer.from("release Wasm");
  const manifest = JSON.stringify({
    tagName: "v1.0.0",
    coreVersion: "1.0.0",
    wasm: { size: wasm.length, sha256: createHash("sha256").update(wasm).digest("hex") },
  });
  const published = new Map();
  const uploads = [];
  await writeFile(join(dist, "core.wasm"), wasm);
  await writeFile(join(dist, "runtime-manifest.json"), manifest);
  const signature = sign("RSA-SHA256", Buffer.from(manifest), privateKey).toString("base64");
  await writeFile(join(dist, "runtime-manifest.sig"), signature);
  return {
    dist,
    published,
    uploads,
    wasm,
    async run({ uploadError, alterDownload, activeKey = publicKey, previousPublicKey } = {}) {
      return publishRuntime("core-v1.0.0", dist, activeKey, async (command, tag, ...args) => {
        assert.equal(tag, "core-v1.0.0");
        if (command === "view") {
          return JSON.stringify({ assets: [...published.keys()].map(name => ({ name })) });
        }
        if (command === "upload") {
          const [path] = args;
          const name = basename(path);
          uploads.push(name);
          assert.ok(!published.has(name));
          if (name === uploadError) throw new Error("Upload interrupted");
          published.set(name, await readFile(path));
          return;
        }
        assert.equal(command, "download");
        const [dirFlag, directory, ...patterns] = args;
        assert.equal(dirFlag, "--dir");
        for (let i = 0; i < patterns.length; i += 2) {
          assert.equal(patterns[i], "--pattern");
          const name = patterns[i + 1];
          await writeFile(join(directory, name), name === alterDownload ? "changed" : published.get(name));
        }
      }, previousPublicKey);
    },
  };
}

test("an interrupted publish resumes with the same staged bundle", async t => {
  const release = await fixture(t);
  await assert.rejects(release.run({ uploadError: "runtime-manifest.json" }), /interrupted/);
  assert.deepEqual([...release.published.keys()], ["core.wasm"]);
  release.uploads.length = 0;
  await release.run();
  assert.deepEqual(release.uploads, ["runtime-manifest.json", "runtime-manifest.sig"]);
  assert.deepEqual(release.published.get("core.wasm"), release.wasm);
  release.uploads.length = 0;
  await release.run();
  assert.deepEqual(release.uploads, []);
});

test("a conflicting partial release stops before uploading missing assets", async t => {
  const release = await fixture(t);
  release.published.set("core.wasm", Buffer.from("different Wasm"));
  await assert.rejects(release.run(), /core\.wasm differs/);
  assert.deepEqual(release.uploads, []);
});

test("downloaded assets must match the staged bundle after upload", async t => {
  const release = await fixture(t);
  await assert.rejects(release.run({ alterDownload: "runtime-manifest.sig" }), /runtime-manifest\.sig differs/);
  assert.equal(release.published.size, 3);
});

test("a bundle with a bad signature cannot change the release", async t => {
  const release = await fixture(t);
  await writeFile(join(release.dist, "runtime-manifest.sig"), "invalid");
  await assert.rejects(release.run(), /signature does not match/);
  assert.deepEqual(release.uploads, []);
});

test("a restored signed release can resume during planned Core key rotation", async t => {
  const release = await fixture(t);
  const { publicKey: activeKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await assert.rejects(release.run({ activeKey }), /signature does not match/);
  assert.deepEqual(release.uploads, []);
  const { signer, assets } = await release.run({ activeKey, previousPublicKey: publicKey });
  assert.equal(signer, publicKey);
  assert.deepEqual(assets, Object.fromEntries([...release.published].map(([name, bytes]) =>
    [name, createHash("sha256").update(bytes).digest("hex")])));
});
