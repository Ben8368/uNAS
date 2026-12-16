import { consumers, providers } from '@product/drivers';

type Provider = {
  id: string;
  title: string;
  provides: readonly string[];
  services: Record<string, object>;
  validate: (source: string, id: string) => { id: string };
};

type Matching<P, K extends string> = P extends { services: Record<K, object> } ? P : never;
type Capability<P> = P extends Provider ? keyof P['services'] & string : never;

// 必选驱动按依赖唯一解析，可选驱动按用户指定的 ID 解析。
export function resolveDriver<P extends Provider, K extends Capability<P>>(
  registry: readonly P[], dependencies: readonly string[], capability: K,
) {
  const matches = registry.filter(p => dependencies.includes(p.id) && p.provides.includes(capability));
  if (matches.length !== 1) throw new Error(`驱动能力 ${capability} 需要唯一的依赖提供方。`);
  const provider = matches[0];
  if (!Object.hasOwn(provider.services, capability) || !provider.services[capability]) {
    throw new Error(`缺少驱动能力的本地实现：${capability}`);
  }
  const { id, title } = provider;
  return { id, title, service: provider.services[capability] as Matching<P, K>['services'][K],
    validate: provider.validate as Matching<P, K>['validate'] };
}

export function driverFor<K extends Capability<typeof providers[number]>>(app: string, capability: K) {
  const consumer = consumers.find(item => item.id === app);
  if (!consumer?.requires.includes(capability)) throw new Error('应用未声明所需的驱动能力。');
  return resolveDriver(providers, consumer.dependencies, capability);
}

export function optionalDrivers(app: string, capability: string) {
  if (!consumers.find(item => item.id === app)?.optionalRequires?.includes(capability)) {
    throw new Error('应用未声明此可选驱动能力。');
  }
  return providers.filter(provider => (provider.provides as readonly string[]).includes(capability)
    && Object.hasOwn(provider.services, capability)).map(({ id, title }) => ({ id, title }));
}

export function selectedDriver<K extends Capability<typeof providers[number]>>(app: string, capability: K, id: string) {
  if (!optionalDrivers(app, capability).some(driver => driver.id === id)) throw new Error('所选驱动不支持此操作。');
  return resolveDriver(providers, [id], capability);
}
