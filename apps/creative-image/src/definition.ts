export const appId = 'creative-image';
export function validate(source: string, id: string) {
  const value = JSON.parse(source);
  if (id !== appId || value?.schemaVersion !== 1 || value.title !== 'AI 生图') throw new Error('生图工作流描述无效。');
  return value;
}
