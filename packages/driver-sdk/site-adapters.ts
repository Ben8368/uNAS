export function selector(value: unknown, optional = false): value is string {
  return typeof value === 'string' && value.length <= 1000 && (optional || Boolean(value.trim()));
}

export function readOperations(source: string, site: string, origin: string) {
  const value = JSON.parse(source);
  if (value?.schemaVersion !== 1 || value.site !== site || value.origin !== origin
    || !value.operations || typeof value.operations !== 'object' || Array.isArray(value.operations)) {
    throw new Error('网站适配包格式或来源无效。');
  }
  return value.operations;
}
