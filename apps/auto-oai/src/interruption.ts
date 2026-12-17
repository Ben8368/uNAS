export function interruptedStatus(phase: string): 'uncertain' | 'review' | 'failed' | 'generation-review' {
  if (phase.startsWith('generation-')) return 'generation-review';
  if (phase === 'sending' || phase === 'reply') return 'uncertain';
  return phase === 'uploading' || phase === 'prepared' || phase === '上传5张图片' || phase === '填写核验提示词' || phase === '检查发送授权' ? 'review' : 'failed';
}
