import type { ImageFile } from './page';

export type ImagePasteTarget<T> = (images: ImageFile[]) => Promise<T>;

// 工作流独占的内存剪贴板。私有字段不会被任务快照序列化。
export class ImageClipboard {
  #images: ImageFile[] = [];

  constructor(private readonly signal: AbortSignal) {}

  copy(image: ImageFile) {
    this.signal.throwIfAborted();
    this.#images.push({ ...image });
  }

  async paste<T>(expected: number, target: ImagePasteTarget<T>): Promise<T> {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(expected) || expected < 1 || this.#images.length !== expected)
      throw new Error('任务剪贴板中的图片数量不符，已停止粘贴。');
    // 交接前先清空。即使目标页只接收了部分附件，也不能重放同一批图片。
    const batch = this.#images;
    this.clear();
    return target(batch);
  }

  clear() {
    this.#images = [];
  }
}
