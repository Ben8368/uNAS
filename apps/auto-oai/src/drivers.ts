import { optionalDrivers, selectedDriver } from '@webos/driver-sdk/resolve';
import type { Job, Selection } from './state';
import { locationAppId } from './definition';
export const sources = optionalDrivers(locationAppId, 'images.search.v1');
export const filters = optionalDrivers(locationAppId, 'ai.vision.v1').filter(driver =>
  optionalDrivers(locationAppId, 'images.paste.v1').some(paste => paste.id === driver.id));
export function sourceDriver(id: string) {
  if (!sources.some(source => source.id === id)) throw new Error('请选择有效的物料来源。');
  return selectedDriver(locationAppId, 'images.search.v1', id);
}
export function filterDriver(id: string) {
  if (!filters.some(filter => filter.id === id)) throw new Error('请选择有效的 AI 筛选驱动。');
  const vision = selectedDriver(locationAppId, 'ai.vision.v1', id);
  const paste = selectedDriver(locationAppId, 'images.paste.v1', id);
  return { ...vision, paste: paste.service.pasteImages };
}
export function resolveSelection(selection: Selection) {
  const search = sourceDriver(selection.source), vision = selection.filter ? filterDriver(selection.filter) : undefined;
  return { search, vision, origins: [...new Set([...search.service.origins, ...(vision?.service.origins ?? [])])] };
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
