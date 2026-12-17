import { browserTabs } from '@kernel/browser'
export { sleep } from '@webos/driver-sdk/page';

export async function navigateSearchTab(place: string, savedTabId: number | null, hostTabId: number | null, searchUrl: (place: string) => string) {
  let reusable = false;
  if (savedTabId !== null && savedTabId !== hostTabId) {
    try {
      const tab = await browserTabs.get(savedTabId);
      const url = new URL(tab.url);
      reusable = url.origin === new URL(searchUrl(place)).origin && !url.username && !url.password;
    } catch {
      // Closed tabs and tabs without a readable URL cannot be reused.
    }
  }
  const options = {url: searchUrl(place), active: true};
  return reusable ? browserTabs.update(savedTabId, options) : browserTabs.open(options);
}

export async function readUtf8File(file: Blob): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (!text.includes('\0')) return text;
  } catch {
    // Invalid UTF-8 must not silently become a different location.
  }
  throw new Error('文件编码有误，请另存为 UTF-8 格式后重新导入，或直接使用 XLSX。');
}

export function jobFailureStatus(phase: string) {
  return phase === 'sending' || phase === 'reply' ? 'uncertain' : 'failed';
}

export function parseCSV(text) {
  const rows=[];let row=[],field='',quoted=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}
    else if(c==='"'&&!field)quoted=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(quoted)throw Error('CSV 引号未闭合');
  if(field||row.length){row.push(field);rows.push(row);}
  return rows;
}
// 保留空行和重复项，合并手动输入后再统一预检。
export function placeColumn(rows: unknown[][]): string[] {
  const first = rows.findIndex(row => row.some(value => String(value ?? '').trim()));
  if (first < 0) return rows.map(() => '');
  const headers = ['地点', '地点名称', '目的地', '地址', 'place', 'location', 'name', 'address'];
  const col = rows[first].findIndex(value => headers.includes(String(value ?? '').trim().toLowerCase()));
  return rows.filter((_, index) => col < 0 || index !== first).map(row => String(row[Math.max(0, col)] ?? ''));
}

export function placesFromRows(rows: unknown[][]): string[] {
  return [...new Set(placeColumn(rows).map(place => place.trim()).filter(Boolean))];
}

export function placeLines(text: string) {
  if (!text) return [];
  const lines = text.split(/\r\n?|\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function precheckPlaces(lines: string[], jobs: { place: string }[]) {
  const existing = new Set(jobs.map(job => job.place));
  const seen = new Set<string>();
  const fresh: string[] = [];
  const examples: string[] = [];
  let blank = 0, duplicate = 0, tooLong = 0, queued = 0;
  for (const line of lines) {
    const place = line.trim();
    if (!place) { blank++; continue; }
    if (seen.has(place)) { duplicate++; continue; }
    seen.add(place);
    const characters = place.length > 300 ? Array.from(place) : undefined;
    if (characters && characters.length > 300) {
      tooLong++;
      if (examples.length < 8) examples.push(characters.slice(0, 30).join('') + '…');
    } else if (existing.has(place)) queued++;
    else fresh.push(place);
  }
  return { nonempty: lines.length - blank, blank, duplicate, tooLong, examples, queued, fresh };
}
export const makeJobs = places => places.map(place=>({id:crypto.randomUUID(),place,status:'pending',phase:'',sources:[],results:[],error:'',token:'',aiUrl:'',aiTab:null}));
export const statuses = {pending:'待处理',running:'处理中',done:'已完成',failed:'待修复',uncertain:'需核对发送状态',review:'需核对上传',historical:'历史暂存结果'};
export function csvCell(v) {
  let s=String(v??''); if(/^[\s\uFEFF]*[=+\-@\t\r]/.test(s))s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
export function exportCSV(jobs) {
  const rows=[['地点','任务状态','图片编号','核验结果','可信程度','视觉依据','物料来源链接','图片来源链接','AI 会话','错误']];
  for(const j of jobs){const n=Math.max(j.sources.length,j.results.length,1);for(let i=0;i<n;i++){const s=j.sources[i]||{},r=j.results.find(x=>x.index===i+1)||{};rows.push([j.place,statuses[j.status],n===1&&!j.sources.length?'':i+1,r.result,r.confidence,r.reason,s.noteUrl,s.url,j.aiUrl,j.error]);}}
  return '\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
}
