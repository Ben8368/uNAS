export type Cover = { url: string; noteUrl: string; title?: string };
export type Chat = { tabId: number; documentId: string; url: string };
export type Adapter = { id: string; origin: string };
export type SearchSelectors = { card: string; cover: string };
export type VisionSelectors = { editor: string; send: string; composer: string; attachments: string; reply: string };
export type SearchAdapter = Adapter & SearchSelectors;
export type VisionAdapter = Adapter & VisionSelectors;
