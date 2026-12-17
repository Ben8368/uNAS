export const origin = 'https://tec-creative.tec-do.cn';
export function validate(source: string, id: string) {
  const config = JSON.parse(source);
  if (id !== 'tec-creative' || config.schemaVersion !== 1 || config.site !== 'tec-creative'
    || config.origin !== origin || config.workflowId !== 7) throw new Error('生图适配配置无效。');
  return { id, origin };
}
