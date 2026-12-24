export type Cover = { url: string; noteUrl: string; title?: string };
export type Chat = { tabId: number; documentId: string; url: string };
export type Adapter = { id: string; origin: string };
export type SearchSelectors = { card: string; cover: string };
export type VisionSelectors = { editor: string; send: string; composer: string; attachments: string; reply: string };
export type SearchAdapter = Adapter & { endpoint?: string };
export type VisionQueryField =
  | { name: string; source: 'window'; path: string[] }
  | { name: string; source: 'cookie'; key: string }
  | { name: string; source: 'storage'; key: string; field: string }
  | { name: string; source: 'timeZone' | 'tabId' | 'os' };
export type VisionNetwork = {
  origin: string; pagePath: string;
  prepare: string; completion: string; conversation: string; gateway: string; uploadPrefix: string; completionQuery: string;
  completionQueryFields: VisionQueryField[];
  prepareBody: Record<string, string | number | boolean>;
  uploadService: { name: string; region: string; version: string; applyAction: string; commitAction: string; fallback: string };
  userIdFields: string[];
  botIdFields: string[];
  conversationRequest: { cmd: number; channel: number; version: string; uplink: string; downlink: string; recent: number };
  messageBlock: number;
};
export type VisionAdapter = Adapter & VisionSelectors & { network?: VisionNetwork };
