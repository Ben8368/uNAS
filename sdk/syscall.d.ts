// 由 WebKernel 的 scripts/syscall-types.mjs 生成。SDK 3，系统调用 v1。
interface WebOsSyscall {
  /** vfs.app */
  (method: 'vfs.open', input: { text: string }): Promise<{ handle: string }>;
  /** vfs.app */
  (method: 'vfs.read', input: { handle: string }): Promise<{ text: string }>;
  /** vfs.app */
  (method: 'vfs.write', input: { handle: string; text: string }): Promise<{ ok: true }>;
  /** vfs.app */
  (method: 'vfs.close', input: { handle: string }): Promise<{ ok: true }>;
  /** storage.app */
  (method: 'storage.read'): Promise<{ preference: string | null }>;
  /** storage.app */
  (method: 'storage.write', input: { text: string }): Promise<{ ok: true }>;
  /** system.memory */
  (method: 'system.memory'): Promise<{ count: number }>;
  /** system.idle */
  (method: 'system.idle'): Promise<{ idle: 'active' | 'idle' | 'locked' }>;
  /** system.platform */
  (method: 'system.platform'): Promise<{ platform: { os: string; arch: string } }>;
  /** system.cpu */
  (method: 'system.cpu'): Promise<{ count: number }>;
  /** system.displays */
  (method: 'system.displays'): Promise<{ count: number }>;
  /** downloads.active */
  (method: 'downloads.active'): Promise<{ count: number }>;
  /** crypto.sha256 */
  (method: 'crypto.sha256', input: { text: string }): Promise<{ digest: string }>;
  /** input.text */
  (method: 'input.text'): Promise<{ text: string }>;
  /** host.capabilities */
  (method: 'host.capabilities'): Promise<{ features: Record<string, boolean> }>;
  /** sample.records */
  (method: 'sample.open'): Promise<{ handle: string }>;
  /** sample.records */
  (method: 'sample.get', input: { handle: string }): Promise<{ records: Array<{ name: string; count: number }> }>;
  /** sample.records */
  (method: 'sample.close', input: { handle: string }): Promise<{ ok: true }>;
  /** events.tabs */
  (method: 'events.tabs.open'): Promise<{ handle: string }>;
  /** events.tabs */
  (method: 'events.tabs.read', input: { handle: string }): Promise<{ events: Array<{ type: string; count: number }> }>;
  /** events.tabs */
  (method: 'events.tabs.close', input: { handle: string }): Promise<{ ok: true }>;
  /** events.downloads */
  (method: 'events.downloads.open'): Promise<{ handle: string }>;
  /** events.downloads */
  (method: 'events.downloads.read', input: { handle: string }): Promise<{ events: Array<{ type: string; count: number }> }>;
  /** events.downloads */
  (method: 'events.downloads.close', input: { handle: string }): Promise<{ ok: true }>;
  /** events.navigation */
  (method: 'events.navigation.open'): Promise<{ handle: string }>;
  /** events.navigation */
  (method: 'events.navigation.read', input: { handle: string }): Promise<{ events: Array<{ type: string; count: number }> }>;
  /** events.navigation */
  (method: 'events.navigation.close', input: { handle: string }): Promise<{ ok: true }>;
  /** events.network */
  (method: 'events.network.open'): Promise<{ handle: string }>;
  /** events.network */
  (method: 'events.network.read', input: { handle: string }): Promise<{ events: Array<{ type: string; count: number }> }>;
  /** events.network */
  (method: 'events.network.close', input: { handle: string }): Promise<{ ok: true }>;
}
declare function runApp(main: (host: { syscall: WebOsSyscall }) => Promise<{ title: string; rows: string[] }>): void;
