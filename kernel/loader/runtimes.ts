import { registryLabels } from '../ipc/registry';
import { compareVersions } from '../security/core-config';
import { isInitialUnasVersion } from '../security/release-series.mjs';

type Binding = {
  id: string; runtime: string; hostApiVersion: number; entry: string;
  capabilities: string[]; dependencies: string[]; legacyBefore?: string;
  optionalRequires?: string[]; provides?: string[];
  validate?: (source: string, id: string) => unknown;
};
const profiles = new Map<string, Binding>();
export function setProfiles(bindings: Binding[]) {
  profiles.clear();
  for (const rule of bindings) profiles.set(rule.id, { ...rule, dependencies: rule.dependencies ?? [] });
}
function same(values: unknown, expected: string[]) {
  return Array.isArray(values) && values.length === expected.length && new Set(values).size === values.length
    && values.every(value => typeof value === 'string' && expected.includes(value));
}

export function supportsRuntime(id: string, name: unknown, api: unknown, capabilities: unknown) {
  const rule = profiles.get(id);
  if (name === 'javascript') {
    const allowed = api === 1 ? ['sample.read'] : ['host.capabilities', 'sample.records', 'input.text', ...Object.keys(registryLabels)];
    return (!rule || rule.runtime === name) && (api === 1 || api === 3)
      && Array.isArray(capabilities) && capabilities.every(c => allowed.includes(c))
      && new Set(capabilities).size === capabilities.length;
  }
  return !!rule && rule.runtime === name && rule.hostApiVersion === api && same(capabilities, rule.capabilities);
}

export function resolveRuntime(id: string, version: string, runtime: unknown, api: unknown,
  file: unknown, capabilities: unknown, dependencies: unknown) {
  const rule = profiles.get(id);
  const name = runtime === undefined ? (api === 1 ? 'javascript' : api === 2 ? 'workflow' : undefined) : runtime;
  if (!supportsRuntime(id, name, api, capabilities)) return;
  if (name === 'javascript') {
    if (file !== 'app.js' || !same(dependencies, [])) return;
    return { capabilities: capabilities as string[], read: (source: string) => ({ runtime: 'javascript', source } as const) };
  }
  if (!rule || rule.entry !== file) return;
  const legacy = rule.legacyBefore && !isInitialUnasVersion(version) && compareVersions(version, rule.legacyBefore) < 0;
  if (!same(dependencies, legacy ? [] : rule.dependencies)) {
    // 旧签名包可能把现已可选的驱动列为必需，仍逐项检查原依赖。
    if (legacy || name !== 'workflow' || !rule.optionalRequires || !Array.isArray(dependencies)) return;
    const additional = dependencies.filter(id => !rule.dependencies.includes(id));
    if (!same(dependencies, [...rule.dependencies, ...additional]) || !additional.every(id => {
      const driver = profiles.get(id);
      return driver?.runtime === 'site-adapter' && driver.provides?.some(cap => rule.optionalRequires.includes(cap));
    })) return;
  }
  return { capabilities: rule.capabilities, read(source: string) {
    if (name === 'desktop') {
      if (JSON.parse(source)?.app !== id) throw new Error('桌面应用入口不匹配。');
      return { runtime: 'desktop', windowId: id } as const;
    }
    if (!rule.validate) throw new Error('缺少本地验证器。');
    const value = rule.validate(source, id);
    if (name === 'workflow') return { runtime: 'workflow', windowId: id, definition: value } as const;
    if (name === 'site-adapter') return { runtime: 'site-adapter', adapter: value } as const;
    throw new Error('未知运行时。');
  } };
}
