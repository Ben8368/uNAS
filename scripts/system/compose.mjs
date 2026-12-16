import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, reservedIds } from './manifests.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
export async function compose(output, kernelApi, features = {}) {
  if (kernelApi !== 1) throw new Error('WebOS 需要 Kernel API 1');
  const apps = await discoverApps(root);
  const generated = join(output, 'generated');
  const driverImports = [], providers = [], consumers = [];
  const workflows = [], desktop = [],
    services = [],
    startups = [],
    // 占用系统名称，已有宿主也会拒绝以 JavaScript 包覆盖它们。
    bindings = [...reservedIds].map(id => JSON.stringify({
      id, runtime: 'system', hostApiVersion: 0, dependencies: [], entry: '', capabilities: [],
    })),
    imports = [],
    modules = [];
  for (const [i, app] of apps.entries()) {
    const {
      id,
      title,
      category,
      description,
      runtime,
      dependencies,
      entry,
      hostApiVersion,
      labels,
      legacyBefore,
      capabilities,
    } = app;
    const source = relative(generated, app.folder).replaceAll('\\', '/');
    const p = (n) => JSON.stringify(`${source}/${n.replace(/\.tsx?$/, '')}`);
    const icon = app.icon ? `static/app/icons/installed/${id}.png` : 'static/app/icons/default/store.png';
    modules.push({ id, title, category, description, runtime, icon: app.icon ? '/' + icon : null });
    if (app.ui)
      desktop.push(
        `{...${JSON.stringify({ id, title, icon: '/' + icon, window: app.window })},load:()=>import(${p(app.ui)})}`,
      );
    if (app.service) {
      driverImports.push(`import { services as d${i} } from ${p(app.service)};\nimport { validate as check${i} } from ${p(app.validator)};`);
      providers.push(`{...${JSON.stringify({ id, title, provides: app.provides })},services:d${i} satisfies Record<${app.provides.map(name => JSON.stringify(name)).join(' | ')}, object>,validate:check${i}}`);
    }
    if (runtime === 'workflow') {
      consumers.push({ id, dependencies, requires: app.requires ?? [], optionalRequires: app.optionalRequires ?? [] });
      workflows.push(`{id:${JSON.stringify(id)},load:()=>import(${p(app.ui)})}`);
    }
    if (app.background) {
      services.push(`import { createBackground as create${i} } from ${p(app.background)};`);
      startups.push(`startBackground(${JSON.stringify(id)}, create${i});`);
    }
    if (app.validator) imports.push(`import { validate as v${i} } from ${p(app.validator)};`);
    bindings.push(
      `{...${JSON.stringify({ id, runtime, hostApiVersion, dependencies, optionalRequires: app.optionalRequires, provides: app.provides, entry, legacyBefore, labels, capabilities })},validate:${app.validator ? `v${i}` : 'undefined'}}`,
    );
  }
  await mkdir(generated, { recursive: true });
  const dependencies = new Set(consumers.flatMap(app => app.dependencies));
  const origins = [...new Set(apps.filter(app => dependencies.has(app.id)
    || app.provides?.some(name => consumers.some(c => c.optionalRequires.includes(name)))).flatMap(app => app.origins ?? []))];
  await writeFile(join(generated, 'workflow-origins.json'), JSON.stringify(origins));
  await writeFile(join(generated, 'workflows.ts'), `export const desktop=[${workflows.join(',\n')}];\n`);
  await writeFile(join(generated, 'workflow-ui.ts'), "export { mountWorkflow } from '@webos/app-runtime/workflow';\n");
  await writeFile(join(generated, 'instances.ts'), features.instances === 1
    ? "export { windows, instanceSnapshot } from '@kernel/instances';\nexport { createTaskRuntime } from '@kernel/tasks';\n"
    : "import { createTaskRuntime as create } from '@kernel/tasks';\n"
      + "export const windows = undefined;\nexport const instanceSnapshot = () => [];\n"
      + "export function createTaskRuntime<T>(...args: [...Parameters<typeof create<T>>, string?]) { return create(args[0], args[1], args[2]); }\n");
  const directory = join(generated, 'app-directory.ts');
  if (features.appDirectory === 1) await writeFile(directory, "export { appDirectory } from '@kernel/packages';\n");
  else await cp(join(import.meta.dirname, 'legacy-app-directory.ts'), directory);
  await writeFile(
    join(generated, 'desktop.ts'),
    `export const modules=${JSON.stringify(modules)};\nexport const desktop=[${desktop.join(',\n')}];\n`,
  );
  await writeFile(join(generated, 'drivers.ts'), [
    ...driverImports,
    `export const providers=[${providers.join(',\n')}] as const;`,
    `export const consumers=${JSON.stringify(consumers)};`,
  ].join('\n') + '\n');
  await writeFile(join(generated, 'services.ts'), [
    "import { startBackground } from '@webos/app-runtime/background';", ...services, ...startups,
  ].join('\n') + '\n');
  await writeFile(
    join(generated, 'bindings.ts'),
    imports.join('\n') + '\nexport const bindings=[' + bindings.join(',\n') + '];\n',
  );
}
