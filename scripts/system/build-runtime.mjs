import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const preview = process.argv.includes("--preview");
const cargoToml = await readFile(resolve(root, "core/Cargo.toml"), "utf8");
const crateVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!/^\d+\.\d+\.\d+$/.test(crateVersion ?? "")) throw new Error("无效的 Core 版本。");
let tag = `core-v${crateVersion}`;
let publishedAt = Date.now();
let privateKey, previewKey;
if (preview) {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  privateKey = pair.privateKey;
  previewKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
} else {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error("GITHUB_EVENT_PATH is required for a signed runtime release.");
  const event = JSON.parse(await readFile(eventPath, "utf8"));
  const release = event.release;
  if (event.action !== "published" || release?.draft !== false || release.prerelease !== false || !/^core-v\d+\.\d+\.\d+$/.test(release.tag_name || "")) {
    throw new Error("Publish a stable core release tagged core-vMAJOR.MINOR.PATCH.");
  }
  tag = release.tag_name;
  publishedAt = Date.parse(release.published_at);
  if (!process.env.CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64) throw new Error("CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64 secret is required.");
  privateKey = createPrivateKey(Buffer.from(process.env.CORE_RUNTIME_SIGNING_PRIVATE_KEY_B64, "base64").toString("utf8"));
}
const tagName = tag.slice("core-".length);
if (tagName !== `v${crateVersion}`) throw new Error("The Core Release tag must match Cargo.toml's package version.");
if (privateKey.asymmetricKeyType !== "rsa") throw new Error("Runtime signing key must be RSA PEM.");
const publicationTime = new Date(publishedAt).toISOString();

const config = JSON.parse(await readFile(resolve(root, "registry/runtime-config.json"), "utf8"));
const minimum = config.minimumExtensionVersion;
if (config.schemaVersion !== 2 || typeof minimum !== "string" || !/^\d+\.\d+\.\d+$/.test(minimum)) {
  throw new Error("无效的 WebOS 运行配置或最低扩展版本。");
}
const coordinate = preview ? "Ben8368/uNAS" : process.env.GITHUB_REPOSITORY ?? "Ben8368/uNAS";
if (!/^[a-z\d-]+\/[a-z\d._-]+$/i.test(coordinate)) throw new Error("无效的 uNAS 发行仓库。");
const [owner, project] = coordinate.split("/");
const url = `https://${owner.toLowerCase()}.github.io/${project}/releases/download/${tagName}/core.wasm`;

const wasmPath = resolve(root, "core/target/wasm32-unknown-unknown/release/webos.wasm");
const wasm = await readFile(wasmPath);
const outputDir = resolve(root, preview ? "dist/preview-core" : "dist");
await mkdir(outputDir, { recursive: true });
const assetPath = resolve(outputDir, "core.wasm");
await writeFile(assetPath, wasm);
const fields = {
  schemaVersion: 1,
  abiVersion: 1,
  coreVersion: tagName.slice(1),
  tagName,
  minimumExtensionVersion: minimum,
  publishedAt: publicationTime,
  wasm: { url, sha256: createHash("sha256").update(wasm).digest("hex"), size: wasm.length },
};
const manifestBytes = Buffer.from(`${JSON.stringify(fields, null, 2)}\n`, "utf8");
const signature = sign("RSA-SHA256", manifestBytes, privateKey);
await writeFile(resolve(outputDir, "runtime-manifest.json"), manifestBytes);
await writeFile(resolve(outputDir, "runtime-manifest.sig"), `${signature.toString("base64")}\n`, "ascii");
if (previewKey) await writeFile(resolve(outputDir, "preview.spki"), previewKey);
console.log(`Built signed runtime ${fields.coreVersion} (${fields.wasm.size} bytes)`);
