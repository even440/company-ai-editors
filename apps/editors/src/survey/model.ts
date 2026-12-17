/**
 * 问卷的数据：content = { desc, qs, set }。答卷不在 content 里，走宿主的 responses 接口。
 */
import type { Kind, SurveyResponse } from '@cai/bridge';
import { lang, listSep } from '../shell/i18n';
import { T } from './i18n';

export type QType = 'single' | 'multi' | 'select' | 'text' | 'rate' | 'date';
/**
 * 附加的文档（2026-12-17，用户：「问卷里支持附加文档」）：说明下面、每道题下面都能放。
 * src 是 file（上传的文件，id 是文件编号）或 doc（宿主里的在线文档，id 是内容编号，kind 是格式）。
 * 不存地址（带令牌、会过期），打开时现拼；name 是附加那一刻的名字，在线文档改了名按现在的显示（useLinked）。
 * 平台要从 content 里认出这些文件（platform 的 modules/docs/doc-images.ts 的 surveyAttached），改格式两边一起改
 */
export interface Att { id: string; src: 'file' | 'doc'; name: string; size?: number; mime?: string; kind?: Kind }
export interface Question { id: string; type: QType; t: string; opts?: string[]; req: boolean; att?: Att[] }
export interface SurveySet { anon: boolean; once: boolean; due: string }
export interface SurveyContent { desc: string; att?: Att[]; qs: Question[]; set: SurveySet }
/** 一道题的答案：多选是数组，评分是 '1'…'5'，其余是字符串 */
export type Answer = string | string[];
export type Answers = Record<string, Answer>;

/** 题型的名字（按界面语言） */
export const QT: Record<QType, string> = T.qt;
export const QTYPES = Object.keys(QT) as QType[];
export const hasOpts = (t: QType) => t === 'single' || t === 'multi' || t === 'select';
/** 新题、新选项的默认文字按界面语言写进内容 */
export const defaultOpts = () => [T.opt(1), T.opt(2)];

let seq = 0;
export const qid = () => 'q' + Date.now().toString(36) + (++seq).toString(36);
export function newQuestion(type: QType, t = T.newQ, opts?: string[]): Question {
  return { id: qid(), type, t, opts: hasOpts(type) ? opts ?? defaultOpts() : undefined, req: false };
}
export function emptyContent(): SurveyContent { return { desc: '', qs: [newQuestion('single')], set: { anon: false, once: true, due: '' } }; }

/** 说明下面、一道题下面最多附加几份 */
export const ATT_MAX = 20;
const ATT_KINDS: Kind[] = ['doc', 'sheet', 'slides', 'base', 'survey', 'mind', 'board', 'flow', 'file'];
/** 只留认得的附件；一份都没有就不写这个键（没附加过的问卷，内容和以前一样） */
function normAtt(raw: unknown): { att?: Att[] } {
  const out: Att[] = [];
  for (const a of Array.isArray(raw) ? raw as Partial<Att>[] : []) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || (a.src !== 'file' && a.src !== 'doc') || out.some((x) => x.id === a.id)) continue;
    const name = typeof a.name === 'string' ? a.name : '';
    out.push(a.src === 'doc' ? { id: a.id, src: 'doc', name, kind: a.kind && ATT_KINDS.includes(a.kind) ? a.kind : 'doc' }
      : { id: a.id, src: 'file', name, ...(typeof a.size === 'number' ? { size: a.size } : {}), ...(typeof a.mime === 'string' ? { mime: a.mime } : {}) });
  }
  return out.length ? { att: out } : {};
}
/** 把新附加的接在后面：已经有的不重复加，超过上限的不要。返回没加进去的份数 */
export function addAtts(to: { att?: Att[] }, add: Att[]): number {
  const list = to.att ?? [], fresh = add.filter((a, i) => !list.some((x) => x.id === a.id) && add.findIndex((x) => x.id === a.id) === i);
  const take = fresh.slice(0, Math.max(0, ATT_MAX - list.length));
  if (take.length) to.att = [...list, ...take];
  return fresh.length - take.length;
}
export function delAtt(from: { att?: Att[] }, id: string): void {
  const list = (from.att ?? []).filter((a) => a.id !== id);
  if (list.length) from.att = list; else delete from.att;
}
/** 整份问卷里附加的在线文档的编号 */
export const linkedIds = (c: SurveyContent): string[] => [...new Set([c, ...c.qs].flatMap((x) => (x.att ?? []).filter((a) => a.src === 'doc').map((a) => a.id)))];

/** 宿主给的 content 可能是 {}（新建）或缺字段，按空内容兜底 */
export function normalize(raw: unknown): SurveyContent {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SurveyContent>;
  if (!Array.isArray(r.qs)) return emptyContent();
  const qs: Question[] = r.qs.filter((q) => q && typeof q === 'object').map((q) => {
    const type = QTYPES.includes(q.type) ? q.type : 'text';
    return { id: String(q.id || qid()), type, t: typeof q.t === 'string' ? q.t : '', opts: hasOpts(type) ? (Array.isArray(q.opts) && q.opts.length ? q.opts.map(String) : defaultOpts()) : undefined, req: !!q.req, ...normAtt(q.att) };
  });
  const set = (r.set && typeof r.set === 'object' ? r.set : {}) as Partial<SurveySet>;
  return { desc: typeof r.desc === 'string' ? r.desc : '', ...normAtt(r.att), qs: qs.length ? qs : [newQuestion('single')], set: { anon: !!set.anon, once: set.once !== false, due: typeof set.due === 'string' ? set.due : '' } };
}

/** 给搜索和 AI 用的纯文本：说明、题目和选项，附加的文档写名字 */
export function plainOf(c: SurveyContent): string {
  const att = (x: { att?: Att[] }, pad = '') => (x.att?.length ? [`${pad}${T.att.title}: ${x.att.map((a) => a.name).join(listSep)}`] : []);
  const lines = [c.desc.trim(), ...att(c)];
  c.qs.forEach((q, i) => { lines.push(`${i + 1}. ${q.t}`); if (q.opts?.length) lines.push('   ' + q.opts.join(' / ')); lines.push(...att(q, '   ')); });
  return lines.filter(Boolean).join('\n');
}

/** 宿主「生成」命令追加的三道常用题 */
export const GEN_QUESTIONS = (): Question[] => [
  newQuestion('rate', T.gen.rate),
  newQuestion('multi', T.gen.multi, [...T.gen.opts]),
  newQuestion('text', T.gen.text),
];

/** 截止日期当天还能填，过了当天就不行 */
export const dueOver = (due: string) => !!due && /^\d{4}-\d{2}-\d{2}$/.test(due) && new Date(due + 'T23:59:59') < new Date();
/** 截止日期按界面语言的写法（2026/10/15、15/10/2026……） */
export const fmtDue = (due: string) => { const d = new Date(due + 'T00:00:00'); return isNaN(d.getTime()) ? due : d.toLocaleDateString(lang); };

export const fmtTime = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(lang, { hour12: false }); };
/** 「10/9 15:25」这种短格式（月日的先后跟界面语言），统计的数字格里用 */
export const fmtShort = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); };
export const isToday = (iso: string) => { const d = new Date(iso), n = new Date(); return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate(); };

/** 某道题所有有效的答案（去掉没填的） */
export function answersOf(q: Question, list: SurveyResponse[]): Answer[] {
  const out: Answer[] = [];
  for (const r of list) {
    const v = r.answers[q.id];
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    out.push(Array.isArray(v) ? v.map(String) : String(v));
  }
  return out;
}
export const fmtAnswer = (v: unknown) => (Array.isArray(v) ? v.join(listSep) : v == null ? '' : String(v));
