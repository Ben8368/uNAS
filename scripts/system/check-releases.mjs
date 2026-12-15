import { checkChannel } from './check-channel.mjs';
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertAppCatalogAvailability, assertAppCatalogCurrent, assertAppReleaseAssets, publishedAppReleases } from "./app-release-health.mjs";
import { readAppCatalog, readAppPublicKey } from "./build-app-distribution.mjs";
import { sha256 } from "./release-audit.mjs";
import { distributionRepository, readStableReleaseByTag } from './release-metadata.mjs';

const day = 24 * 60 * 60 * 1000;
const hongKongTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Hong_Kong",
  dateStyle: "short",
  timeStyle: "medium",
  hourCycle: "h23",
});
const config = JSON.parse(readFileSync(new URL("../../registry/runtime-config.json", import.meta.url), "utf8"));

const kernelPackage = JSON.parse(readFileSync(new URL("../../kernel/package.json", import.meta.url), "utf8"));

function download(tag, name, options = {}) {
  return execFileSync('gh', ['release', 'download', tag, '-R', distributionRepository,
    '--pattern', name, '--output', '-'], { maxBuffer: 32 * 1024 * 1024, timeout: 60_000, ...options });
}

function requireAssets(release, names) {
  const assets = new Set(release.assets.filter(asset => asset.state === "uploaded" && asset.size > 0).map(asset => asset.name));
  for (const name of names) {
    if (!assets.has(name)) throw new Error(`${release.tag_name} is missing ${name}.`);
  }
}

function systemModules() {
  const channel = download('os-stable','channel.json');
  const key = readAppPublicKey('SYSTEM_PUBLIC_KEY_B64',process.env.SYSTEM_PUBLIC_KEY_B64);
  const record = checkChannel(channel,channel,key);
  if (record.kernelApi !== 1 || !/^\d+\.\d+\.\d+$/.test(record.version)) throw new Error('通道版本异常。');
  const pat = JSON.parse(download('os-v'+record.version,'WebOS-v'+record.version+'.pat'));
  if (pat.channel !== String(channel) || sha256(Buffer.from(pat.payload)) !== record.sha256 || record.revoked.includes(record.sha256)) throw new Error('稳定镜像不匹配或已撤销。');
  if (record.expires-Date.now() <= 7*day) console.log('::warning::系统镜像将在 7 天内过期。');
  return JSON.parse(pat.payload).modules;
}

function releasedModules(release, asset, folder) {
  const directory = mkdtempSync(join(tmpdir(), "webos-release-health-"));
  const zip = join(directory, asset.name);
  try {
    execFileSync("gh", ["release", "download", release.tag_name, "-R", distributionRepository,
      "--pattern", asset.name, "--output", zip], { timeout: 60_000 });
    if (asset.digest !== `sha256:${sha256(readFileSync(zip))}`) {
      throw new Error(`${asset.name} does not match its published SHA-256.`);
    }
    const path = `${folder}/build-meta.json`;
    const command = process.platform === "win32" ? ["tar.exe", "-xOf"] : ["unzip", "-p"];
    const [tool, flag] = command;
    const meta = JSON.parse(execFileSync(tool, [flag, zip, path], { maxBuffer: 16 * 1024 }));
    if (meta.version !== release.tag_name.slice(1)) throw new Error("Unexpected extension build version.");
    if (meta.schemaVersion !== 4 || meta.projectName !== 'webkernel' || meta.webosSha)
      throw new Error('uNAS 的扩展发行必须使用纯 WebKernel 构建。');
    return systemModules();
  } finally {
    rmSync(zip, { force: true });
    rmdirSync(directory);
  }
}

if (!/^\d+\.\d+\.\d+$/.test(config.latestCoreVersion)) throw new Error("Invalid latestCoreVersion.");
let releases;
const getReleases = () => releases ??= publishedAppReleases();
const runtime = readStableReleaseByTag(distributionRepository, `core-v${config.latestCoreVersion}`, getReleases);
requireAssets(runtime, ["core.wasm", "runtime-manifest.json", "runtime-manifest.sig"]);

const extension = readStableReleaseByTag(distributionRepository, `v${kernelPackage.version}`, getReleases);
const version = extension.tag_name.slice(1);
const artifactName = kernelPackage.artifactName;
const zipName = `${artifactName}-${extension.tag_name}.zip`;
requireAssets(extension, [zipName, zipName + '.sig']);
const extensionZip = extension.assets.find(asset => asset.name === zipName);
const releasedAt = new Date(extension.published_at).toISOString();
const expiresAt = Date.parse(releasedAt) + 30 * day;
const remaining = expiresAt - Date.now();
const summary = `已核对 Core ${runtime.tag_name} 发布资产。WebKernel ${extension.tag_name} 授权到期时间为 ${hongKongTime.format(expiresAt)} 香港时间 (UTC+8)。`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
if (config.releaseWindows[version] !== releasedAt) {
  throw new Error(`Register releaseWindows["${version}"] as "${releasedAt}" using the first published timestamp.`);
}
if (config.releaseBuildIds?.[version] !== `github-release-${extension.id}`) {
  throw new Error(`扩展 v${version} 的 releaseBuildIds 登记与 GitHub Release ID 不一致。`);
}
if (remaining <= 0) throw new Error("The latest stable WebKernel release lease has expired.");
if (remaining <= 7 * day) console.log("::warning::The latest stable WebKernel release lease expires within 7 days.");

const appKeys = Object.entries({
  CORE_APP_PUBLIC_KEY_B64: process.env.CORE_APP_PUBLIC_KEY_B64,
  CORE_APP_PREVIOUS_PUBLIC_KEY_B64: process.env.CORE_APP_PREVIOUS_PUBLIC_KEY_B64,
}).filter(([, value]) => value).map(([name, value]) => readAppPublicKey(name, value));
if (!appKeys.length) throw new Error("CORE_APP_PUBLIC_KEY_B64 is required to check the published app catalog.");
const signedCatalog = getReleases().some(release => release.tag_name === 'apps-stable' && !release.draft)
  ? download('apps-stable', 'catalog.json')
  : readFileSync(new URL("../../registry/catalog.json", import.meta.url));
const catalog = readAppCatalog(signedCatalog, appKeys);
assertAppCatalogCurrent(catalog);
const packages = assertAppReleaseAssets(catalog, getReleases());
assertAppCatalogAvailability(catalog, packages, releasedModules(extension, extensionZip, artifactName), version);
console.log(`已核对签名应用目录序号 ${catalog.sequence} 的发布资产及依赖。`);
if (Date.parse(catalog.expiresAt) - Date.now() <= 7 * day) {
  console.log("::warning::The published app catalog expires within 7 days.");
}
