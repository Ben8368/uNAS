import { invokeCore, type CoreIdentity } from '@kernel/wasm';

export async function getCorePrompt(place: string, token: string, expected?: CoreIdentity): Promise<string> {
  const result = await invokeCore(expected, { op: 'prompt', place, token });
  if (typeof result?.prompt !== 'string' || !result.prompt) throw new Error('Core 没有生成有效提示词。');
  return result.prompt;
}

export async function parseCoreReply(text: string, token: string, expected?: CoreIdentity): Promise<any[] | null> {
  const result = await invokeCore(expected, { op: 'parse', text, token });
  return Array.isArray(result) ? result : null;
}
