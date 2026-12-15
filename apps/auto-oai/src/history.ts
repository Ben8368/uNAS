import type { Job } from './state'
import { locationAppId } from './definition'

export function historyRecords(jobs: Job[]) {
  return jobs.filter(job => ['done', 'historical'].includes(job.status) && job.results.length).map(job => ({
    id: locationAppId, version: job.application?.version ?? 'legacy', recordId: job.id,
    result: [job.place, ...job.results.map(({ index, result, confidence, reason }) =>
      '图片 ' + index + ' · ' + result + ' · ' + confidence + ' · ' + reason)].join('\n'),
  }))
}
