import { optionalDrivers, selectedDriver } from '@webos/driver-sdk/resolve';
import type { Job, Selection } from './state';
import { locationAppId } from './definition';
export const sources = optionalDrivers(locationAppId, 'images.search.v1');
export const filters = optionalDrivers(locationAppId, 'ai.vision.v1');
export const pastes = optionalDrivers(locationAppId, 'images.paste.v1');
export const generators = optionalDrivers(locationAppId, 'images.generate.v1');
export function generationDriver(id: string) {
  return selectedDriver(locationAppId, 'images.generate.v1', id);
}
export function sourceDriver(id: string) {
  if (!sources.some(source => source.id === id)) throw new Error('请选择有效的物料来源。');
  return selectedDriver(locationAppId, 'images.search.v1', id);
}
export function filterDriver(id: string) {
  if (!filters.some(filter => filter.id === id)) throw new Error('请选择有效的 AI 筛选驱动。');
  return selectedDriver(locationAppId, 'ai.vision.v1', id);
}
export function pasteDriver(id: string) {
  if (!pastes.some(paste => paste.id === id)) throw new Error('请选择有效的图片交接驱动。');
  return selectedDriver(locationAppId, 'images.paste.v1', id);
}
export function resolveSelection(selection: Selection) {
  const search = sourceDriver(selection.source), vision = selection.filter ? filterDriver(selection.filter) : undefined;
  // 老队列未保存交接驱动时，沿用视觉驱动同包提供的 paste 能力。
  const pasteId = selection.paste ?? (selection.filter && pastes.some(item => item.id === selection.filter) ? selection.filter : undefined);
  const paste = pasteId ? pasteDriver(pasteId) : undefined;
  if (vision && !paste) throw new Error('选择 AI 筛选时还需要选择图片交接驱动。');
  if (paste && !vision) throw new Error('图片交接驱动需要 AI 筛选驱动。');
  if (vision && paste && vision.service.origins.join() !== paste.service.origins.join())
    throw new Error('AI 筛选与图片交接驱动必须属于同一网站。');
  const generation = selection.generation && generationDriver(selection.generation.driver);
  return { search, vision, paste, generation, origins: [...new Set([...search.service.origins, ...(vision?.service.origins ?? []), ...(paste?.service.origins ?? []),
    ...(generation?.service.origins ?? [])])] };
}
export function originalFilter(job: Job) {
  if (job.selection?.filter) return filterDriver(job.selection.filter);
  const matches = filters.filter(({ id }) => job.siteApplications
    ? job.siteApplications.some(app => app.id === id)
    : [job.aiUrl, job.chat?.url].some(url => url?.startsWith(filterDriver(id).service.legacyAdapter.origin + '/')));
  if (matches.length !== 1) throw new Error('无法确认原任务固定的视觉适配包。');
  return filterDriver(matches[0].id);
}
export function originalSource(job: Job) {
  const id = job.selection?.source ?? sources.find(source => job.siteApplications?.some(app => app.id === source.id))?.id;
  return id && sources.some(source => source.id === id) ? sourceDriver(id) : undefined;
}
