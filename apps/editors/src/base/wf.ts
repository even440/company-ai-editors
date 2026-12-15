/**
 * 工作流（照 Lark 多维表格左边的「工作流」，用户 2026-12-15：「补充优化，尤其是流程」）：什么时候触发 → 依次做哪几步。
 * 这里只有定义的样子和编辑它要用的逻辑，不碰 DOM；真正去跑的是宿主的服务器（平台的 docs/base-flows.ts）——没人开着表格时定时的、到期提醒的也要能跑，
 * 而且同一件事不能开着几个窗口就跑几遍。两边认的是同一份定义，改了格式两边一起改（README 的「工作流」一节）。
 *
 * 引用：「哪一步.什么」。触发那条记录的步骤编号固定是 T；什么可以是字段编号，也可以是 # 开头的几样（见 REF_EXTRA）。
 * 文字里的引用写成 {{T.f1}}，跑的时候换成当时的值。
 */
import { assignable } from './book';
import { isChoice, isLink, isUserType, opNoVal, uid, type Content, type Field, type FilterOp, type Sort } from './model';

/** 一个条件：src 是左边（触发条件、查找条件里是那张表的字段编号；「条件判断」里是引用），右边是固定值（val / vals）或者引用（ref） */
export interface WfCond { src: string; op: FilterOp; val?: string; vals?: string[]; ref?: string }
export interface WfConds { any?: boolean; list: WfCond[] }
/** 给一个字段填什么：固定值、带引用的文字、直接引用一个值、现在的时间、触发的人、下一个选项、关联某一步的记录、清空 */
export type WfHow = 'val' | 'tpl' | 'ref' | 'now' | 'by' | 'next' | 'rec' | 'clear';
export interface WfSet { fid: string; how: WfHow; val?: unknown; ref?: string }
export type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';
export const REPEATS: Repeat[] = ['once', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'yearly'];
export type Trigger =
  | { on: 'add'; table: string; conds?: WfConds }
  /** fields 是关注哪些字段，空的是哪个字段改了都算 */
  | { on: 'change'; table: string; fields: string[]; conds?: WfConds }
  /** 新增、修改以后变成满足条件的那一刻；本来就满足、改的是别的字段不再触发 */
  | { on: 'match'; table: string; conds: WfConds }
  /** 日期字段的那天（days 负数是提前几天、正数是过了几天）的 at 点 */
  | { on: 'date'; table: string; fid: string; days: number; at: string; conds?: WfConds }
  | { on: 'cron'; first: string; at: string; repeat: Repeat }
  | { on: 'button'; table: string };
export type TriggerOn = Trigger['on'];
export const TRIGGERS: TriggerOn[] = ['add', 'change', 'match', 'date', 'cron', 'button'];
interface StepBase { id: string; name?: string }
export type Step = StepBase & (
  | { do: 'if'; conds: WfConds; yes: Step[]; no: Step[] }
  /** 对「查找记录」找到的每一条做一遍里面的步骤；里面引用这一步就是正在处理的那条 */
  | { do: 'loop'; from: string; body: Step[] }
  | { do: 'find'; table: string; conds: WfConds; sort?: Sort; none: 'go' | 'stop' }
  | { do: 'add'; table: string; set: WfSet[] }
  /** 改哪条：某一步的记录（触发的、查找到的全部、循环里正在处理的、刚新增的） */
  | { do: 'set'; target: string; set: WfSet[] }
  | { do: 'msg'; users: string[]; groups: string[]; refs: string[]; title: string; text: string }
  | { do: 'http'; url: string; body: string }
);
export type StepDo = Step['do'];
export const STEP_GROUPS: [key: 'data' | 'logic' | 'out', StepDo[]][] = [['data', ['find', 'add', 'set']], ['logic', ['if', 'loop']], ['out', ['msg', 'http']]];
export interface WfDef { trigger: Trigger | null; steps: Step[] }

export const TRIG = 'T';
/** 除了字段以外能引用的：触发的人、现在、今天、找到几条 */
export const REF_EXTRA = ['#by', '#now', '#today', '#count'] as const;
export type RefExtra = (typeof REF_EXTRA)[number];
export const refOf = (step: string, what: string) => `${step}.${what}`;
export const splitRef = (ref: string): [step: string, what: string] => { const i = ref.indexOf('.'); return i < 0 ? [ref, ''] : [ref.slice(0, i), ref.slice(i + 1)]; };
export const TOKEN = /\{\{([^{}\s]+)\}\}/g;

/** 图标、底色：画布、步骤列表、日志都用它 */
export const WF_LOOK: Record<TriggerOn | StepDo, [icon: string, tint: string]> = {
  add: ['wf-add', 'purple'], change: ['wf-change', 'purple'], match: ['wf-match', 'purple'], date: ['wf-time', 'purple'], cron: ['wf-cron', 'purple'], button: ['ft-button', 'purple'],
  if: ['wf-if', 'teal'], loop: ['wf-loop', 'teal'], find: ['wf-find', 'blue'], msg: ['wf-msg', 'green'], http: ['wf-http', 'orange'], set: ['wf-change', 'blue'],
};
/** 新增记录这一步和「新增记录时」这个触发同名：步骤的颜色按步骤来 */
export const stepLook = (d: StepDo): [string, string] => (d === 'add' ? ['wf-add', 'blue'] : WF_LOOK[d]);

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown, max = 200) => (typeof x === 'string' ? x.slice(0, max) : '');
const strs = (x: unknown, max = 50) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && !!y).slice(0, max) : []);
const OPS: FilterOp[] = ['has', 'nhas', 'eq', 'ne', 'gt', 'lt', 'empty', 'nempty'], HOWS: WfHow[] = ['val', 'tpl', 'ref', 'now', 'by', 'next', 'rec', 'clear'];
export const MAX_STEPS = 50;
const clock = (x: unknown) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(x)) ? String(x) : '09:00');

function condsIn(x: unknown): WfConds {
  const o = isObj(x) ? x : {};
  return { ...(o.any === true ? { any: true } : {}), list: (Array.isArray(o.list) ? o.list : []).filter(isObj).slice(0, 20).map((c): WfCond => ({ src: str(c.src), op: OPS.includes(c.op as FilterOp) ? (c.op as FilterOp) : 'eq', ...(str(c.ref) ? { ref: str(c.ref) } : { val: str(c.val, 1000), ...(strs(c.vals).length > 1 ? { vals: strs(c.vals) } : {}) }) })) };
}
const setsIn = (x: unknown): WfSet[] => (Array.isArray(x) ? x : []).filter(isObj).slice(0, 50).map((s): WfSet => ({ fid: str(s.fid), how: HOWS.includes(s.how as WfHow) ? (s.how as WfHow) : 'val', ...(s.val !== undefined ? { val: s.val } : {}), ...(str(s.ref) ? { ref: str(s.ref) } : {}) }));
/** 存着的、服务器给的定义整理成可用的样子，坏掉的丢掉 */
export function normalizeDef(raw: unknown): WfDef {
  const o = isObj(raw) ? raw : {}, t = isObj(o.trigger) ? o.trigger : null, table = str(t?.table), seen = new Set<string>([TRIG]);
  let left = MAX_STEPS;
  const trigger: Trigger | null = !t ? null
    : t.on === 'add' ? { on: 'add', table, conds: condsIn(t.conds) } : t.on === 'change' ? { on: 'change', table, fields: strs(t.fields, 200), conds: condsIn(t.conds) } : t.on === 'match' ? { on: 'match', table, conds: condsIn(t.conds) }
      : t.on === 'date' ? { on: 'date', table, fid: str(t.fid), days: Math.max(-365, Math.min(365, Math.round(Number(t.days) || 0))), at: clock(t.at), conds: condsIn(t.conds) }
        : t.on === 'cron' ? { on: 'cron', first: /^\d{4}-\d{2}-\d{2}$/.test(String(t.first)) ? String(t.first) : '', at: clock(t.at), repeat: REPEATS.includes(t.repeat as Repeat) ? (t.repeat as Repeat) : 'daily' } : t.on === 'button' ? { on: 'button', table } : null;
  const steps = (x: unknown): Step[] => (Array.isArray(x) ? x : []).filter(isObj).flatMap((s): Step[] => {
    if (left <= 0) return [];
    let id = str(s.id, 40).replace(/[^\w-]/g, '') || uid('s'); while (seen.has(id)) id += 'x';
    const base: StepBase = { id, ...(str(s.name, 60) ? { name: str(s.name, 60) } : {}) };
    const one: Step | null = s.do === 'if' ? { ...base, do: 'if', conds: condsIn(s.conds), yes: [], no: [] } : s.do === 'loop' ? { ...base, do: 'loop', from: str(s.from), body: [] }
      : s.do === 'find' ? { ...base, do: 'find', table: str(s.table), conds: condsIn(s.conds), ...(isObj(s.sort) && str(s.sort.fid) ? { sort: { fid: str(s.sort.fid), dir: s.sort.dir === 'desc' ? 'desc' : 'asc' } } : {}), none: s.none === 'stop' ? 'stop' : 'go' }
        : s.do === 'add' ? { ...base, do: 'add', table: str(s.table), set: setsIn(s.set) } : s.do === 'set' ? { ...base, do: 'set', target: str(s.target), set: setsIn(s.set) }
          : s.do === 'msg' ? { ...base, do: 'msg', users: strs(s.users), groups: strs(s.groups, 10), refs: strs(s.refs, 20), title: str(s.title, 200), text: str(s.text, 4000) } : s.do === 'http' ? { ...base, do: 'http', url: str(s.url, 2000), body: str(s.body, 8000) } : null;
    if (!one) return [];
    seen.add(id); left--;
    if (one.do === 'if') { one.yes = steps(s.yes); one.no = steps(s.no); } else if (one.do === 'loop') one.body = steps(s.body);
    return [one];
  });
  return { trigger, steps: steps(o.steps) };
}

/* ---------- 在树上找、改 ---------- */
export const stepsOf = (s: Step): Step[][] => (s.do === 'if' ? [s.yes, s.no] : s.do === 'loop' ? [s.body] : []);
/** 从上到下编号（画布上每张卡片左上角的数字）：触发是 1，分支、循环里的接着往下数 */
export function numbered(def: WfDef): Map<string, number> {
  const out = new Map<string, number>([[TRIG, 1]]); let n = 1;
  const walk = (list: Step[]) => { for (const s of list) { out.set(s.id, ++n); stepsOf(s).forEach(walk); } };
  walk(def.steps); return out;
}
export function findStep(list: Step[], id: string): Step | null { for (const s of list) { if (s.id === id) return s; for (const sub of stepsOf(s)) { const x = findStep(sub, id); if (x) return x; } } return null; }
/** 每一层的步骤列表过一遍 fn（从里到外），改树都用它 */
const mapLists = (list: Step[], fn: (l: Step[], at: string) => Step[], at: string): Step[] => fn(list.map((s): Step => (s.do === 'if' ? { ...s, yes: mapLists(s.yes, fn, s.id + ':yes'), no: mapLists(s.no, fn, s.id + ':no') } : s.do === 'loop' ? { ...s, body: mapLists(s.body, fn, s.id + ':body') } : s)), at);
/** 插到哪：at 是哪个列表（'' 是最外层，'<步骤>:yes' / ':no' / ':body'），i 是第几个的位置 */
export const insertStep = (list: Step[], at: string, i: number, s: Step) => mapLists(list, (l, here) => (here === at ? [...l.slice(0, i), s, ...l.slice(i)] : l), '');
export const replaceStep = (list: Step[], s: Step) => mapLists(list, (l) => l.map((x) => (x.id === s.id ? s : x)), '');
export const removeStep = (list: Step[], id: string) => mapLists(list, (l) => l.filter((x) => x.id !== id), '');
/** 复制一步（连同分支里的）：编号都换新的，里面互相引用的跟着换 */
export function cloneStep(s: Step): Step {
  const ids = new Map<string, string>(); const walk = (x: Step) => { ids.set(x.id, uid('s')); stepsOf(x).flat().forEach(walk); }; walk(s);
  let text = JSON.stringify(s); for (const [a, b] of ids) text = text.split(`"${a}"`).join(`"${b}"`).split(`"${a}.`).join(`"${b}.`).split(`{{${a}.`).join(`{{${b}.`);
  return JSON.parse(text) as Step;
}

/* ---------- 能引用什么 ---------- */
interface TableLike extends Content { id: string; name: string }
/** 一步能给后面用的东西：是哪张表的记录（能引用它的字段）、是不是一串记录、另外能引用的几样 */
export interface Source { id: string; table: TableLike | null; many: boolean; extra: RefExtra[] }
const tableIn = (tables: TableLike[], id: string | undefined) => tables.find((t) => t.id === id) ?? null;
/** 触发的那条记录；定时触发没有记录，只有时间 */
const triggerSource = (def: WfDef, tables: TableLike[]): Source => { const t = def.trigger; return { id: TRIG, table: t && t.on !== 'cron' ? tableIn(tables, t.table) : null, many: false, extra: [...(t && t.on !== 'cron' && t.on !== 'date' ? ['#by' as const] : []), '#now', '#today'] }; };
/**
 * 走到某一步时，前面有哪些东西能引用：触发的、同一条路上排在它前面的步骤、包着它的循环。别的分支里的用不了（那条路可能没走）。
 * id 是空的时算整条走完以后
 */
export function sourcesAt(def: WfDef, tables: TableLike[], id: string): Source[] {
  const out: Source[] = [triggerSource(def, tables)];
  const add = (s: Step): void => {
    if (s.do === 'find') out.push({ id: s.id, table: tableIn(tables, s.table), many: true, extra: ['#count'] });
    else if (s.do === 'add') out.push({ id: s.id, table: tableIn(tables, s.table), many: false, extra: [] });
  };
  const walk = (list: Step[]): boolean => {
    for (const s of list) {
      if (s.id === id) return true;
      const mark = out.length;
      if (s.do === 'loop') { const from = out.find((x) => x.id === s.from); out.push({ id: s.id, table: from?.table ?? null, many: false, extra: [] }); if (walk(s.body)) return true; }
      else if (s.do === 'if') { if (walk(s.yes)) return true; out.length = mark; if (walk(s.no)) return true; }
      out.length = mark; add(s);
    }
    return false;
  };
  walk(def.steps);
  return out;
}
/** 一个引用指着什么；前面的步骤删了、字段删了是 null */
export function resolveRef(ref: string, sources: Source[]): { src: Source; field: Field | null; extra: RefExtra | null } | null {
  const [sid, what] = splitRef(ref), src = sources.find((x) => x.id === sid); if (!src) return null;
  if (what.startsWith('#')) return src.extra.includes(what as RefExtra) ? { src, field: null, extra: what as RefExtra } : null;
  const field = src.table?.fields.find((f) => f.id === what);
  return field ? { src, field, extra: null } : null;
}

/** 一个字段在工作流里能怎么填 */
export function wfHows(f: Field, sources: Source[]): WfHow[] {
  if (isLink(f.type)) return [...(sources.some((s) => s.table?.id === f.to) ? ['rec' as const] : []), 'ref', 'clear'];
  const texty = f.type === 'text' || f.type === 'url' || f.type === 'email' || f.type === 'phone' || f.type === 'barcode' || f.type === 'location';
  return [texty ? 'tpl' : 'val', 'ref', ...(f.type === 'date' ? ['now' as const] : []), ...(isUserType(f.type) && sources[0]?.extra.includes('#by') ? ['by' as const] : []), ...(isChoice(f.type) ? ['next' as const] : []), 'clear'];
}
export const wfAssignable = assignable;

/* ---------- 设没设完 ---------- */
export type Problem = 'trigger' | 'table' | 'field' | 'conds' | 'record' | 'sets' | 'to' | 'text' | 'url' | 'from' | 'ref' | 'steps';
const condsBad = (c: WfConds | undefined, fieldOk: (src: string) => boolean, sources: Source[], must: boolean): Problem | null => {
  if (!c?.list.length) return must ? 'conds' : null;
  for (const x of c.list) { if (!x.src || !fieldOk(x.src)) return 'conds'; if (!opNoVal(x.op) && (x.ref !== undefined ? !resolveRef(x.ref, sources) : !x.val && !x.vals?.length)) return 'conds'; }
  return null;
};
const textBad = (text: string, sources: Source[]) => [...text.matchAll(TOKEN)].some((m) => !resolveRef(m[1], sources));
export function triggerProblem(def: WfDef, tables: TableLike[]): Problem | null {
  const t = def.trigger; if (!t) return 'trigger';
  if (t.on === 'cron') return t.first ? null : 'field';
  const table = tableIn(tables, t.table); if (!table) return 'table';
  if (t.on === 'button') return null;
  if (t.on === 'date' && !['date', 'created', 'updated'].includes(table.fields.find((f) => f.id === t.fid)?.type ?? '')) return 'field';
  return condsBad(t.conds, (src) => table.fields.some((f) => f.id === src), [], t.on === 'match');
}
export function stepProblem(def: WfDef, tables: TableLike[], s: Step): Problem | null {
  const sources = sourcesAt(def, tables, s.id);
  const setsBad = (list: WfSet[], table: TableLike): Problem | null => (!list.length ? 'sets' : list.some((x) => {
    const f = table.fields.find((y) => y.id === x.fid); if (!f || !assignable(f)) return true;
    return x.how === 'ref' ? !resolveRef(x.ref ?? '', sources) : x.how === 'rec' ? !sources.some((y) => y.id === x.ref && y.table?.id === f.to) : x.how === 'tpl' ? textBad(String(x.val ?? ''), sources) : false;
  }) ? 'sets' : null);
  switch (s.do) {
    case 'if': return condsBad(s.conds, (src) => !!resolveRef(src, sources), sources, true);
    case 'loop': return sources.some((x) => x.id === s.from && x.many) ? (s.body.length ? null : 'steps') : 'from';
    case 'find': { const t = tableIn(tables, s.table); return t ? condsBad(s.conds, (src) => t.fields.some((f) => f.id === src), sources, false) : 'table'; }
    case 'add': { const t = tableIn(tables, s.table); return t ? setsBad(s.set, t) : 'table'; }
    case 'set': { const t = sources.find((x) => x.id === s.target)?.table; return t ? setsBad(s.set, t) : 'record'; }
    case 'msg': return !s.users.length && !s.groups.length && !s.refs.length ? 'to' : s.refs.some((x) => !resolveRef(x, sources)) ? 'ref' : !s.text.trim() && !s.title.trim() ? 'text' : textBad(s.text + s.title, sources) ? 'ref' : null;
    case 'http': return !/^https:\/\//i.test(s.url.trim()) ? 'url' : textBad(s.url + s.body, sources) ? 'ref' : null;
  }
}
/** 哪几步没设完：步骤编号 → 差什么 */
export function problems(def: WfDef, tables: TableLike[]): Map<string, Problem> {
  const out = new Map<string, Problem>(), t = triggerProblem(def, tables); if (t) out.set(TRIG, t);
  const walk = (list: Step[]) => { for (const s of list) { const p = stepProblem(def, tables, s); if (p) out.set(s.id, p); stepsOf(s).forEach(walk); } };
  walk(def.steps); if (!def.steps.length && !t) out.set('', 'steps');
  return out;
}

/* ---------- 新建一步、模板 ---------- */
export function blankStep(d: StepDo, sources: Source[], tables: TableLike[]): Step {
  const id = uid('s'), here = tables[0]?.id ?? '', lastMany = [...sources].reverse().find((x) => x.many), last = [...sources].reverse().find((x) => x.table);
  switch (d) {
    case 'if': return { id, do: 'if', conds: { list: [{ src: '', op: 'eq', val: '' }] }, yes: [], no: [] };
    case 'loop': return { id, do: 'loop', from: lastMany?.id ?? '', body: [] };
    case 'find': return { id, do: 'find', table: here, conds: { list: [] }, none: 'go' };
    case 'add': return { id, do: 'add', table: here, set: [] };
    case 'set': return { id, do: 'set', target: last?.id ?? '', set: [] };
    case 'msg': return { id, do: 'msg', users: [], groups: [], refs: [], title: '', text: '' };
    case 'http': return { id, do: 'http', url: '', body: '' };
  }
}
export function blankTrigger(on: TriggerOn, table: TableLike, today: string): Trigger {
  switch (on) {
    case 'add': return { on, table: table.id, conds: { list: [] } };
    case 'change': return { on, table: table.id, fields: [], conds: { list: [] } };
    case 'match': return { on, table: table.id, conds: { list: [{ src: '', op: 'eq', val: '' }] } };
    case 'date': return { on, table: table.id, fid: table.fields.find((f) => f.type === 'date')?.id ?? '', days: 0, at: '09:00', conds: { list: [] } };
    case 'cron': return { on, first: today, at: '09:00', repeat: 'daily' };
    case 'button': return { on, table: table.id };
  }
}
export type Template = 'blank' | 'newMsg' | 'stageMsg' | 'dueMsg' | 'weekly' | 'onDone';
/** 几个常用的开头：照这张表现有的字段填好，填不上的留给人补 */
export function fromTemplate(k: Template, t: TableLike, today: string, text: { title: (name: string) => string; added: string; stage: string; due: string; weekly: string }): WfDef {
  const person = t.fields.find((f) => f.type === 'user'), choice = t.fields.find((f) => f.type === 'stage') ?? t.fields.find((f) => f.type === 'select'), date = t.fields.find((f) => f.type === 'date'), name = t.fields.find((f) => f.type === 'text');
  const it = name ? `{{T.${name.id}}}` : '', last = choice?.opts?.find((o) => choice.flow?.steps?.[o[0]]?.end === 'done')?.[0] ?? choice?.opts?.at(-1)?.[0] ?? '';
  const msg = (body: string): Step => ({ id: uid('s'), do: 'msg', users: [], groups: [], refs: person ? [`T.${person.id}`] : [], title: text.title(t.name), text: body });
  switch (k) {
    case 'newMsg': return { trigger: { on: 'add', table: t.id, conds: { list: [] } }, steps: [msg(`${text.added}${it}`)] };
    case 'stageMsg': return { trigger: { on: 'change', table: t.id, fields: choice ? [choice.id] : [], conds: { list: [] } }, steps: [msg(`${it}${text.stage}${choice ? `{{T.${choice.id}}}` : ''}`)] };
    case 'dueMsg': return { trigger: { on: 'date', table: t.id, fid: date?.id ?? '', days: -1, at: '09:00', conds: { list: choice && last ? [{ src: choice.id, op: 'ne', val: last }] : [] } }, steps: [msg(`${it}${text.due}${date ? `{{T.${date.id}}}` : ''}`)] };
    case 'weekly': { const find: Step = { id: uid('s'), do: 'find', table: t.id, conds: { list: choice && last ? [{ src: choice.id, op: 'ne', val: last }] : [] }, none: 'stop' }; return { trigger: { on: 'cron', first: today, at: '09:00', repeat: 'weekly' }, steps: [find, { ...msg(`${text.weekly}{{${find.id}.#count}}`), refs: [] } as Step] }; }
    case 'onDone': { const when = t.fields.find((f) => f.type === 'date' && f !== date) ?? date; return { trigger: { on: 'match', table: t.id, conds: { list: [{ src: choice?.id ?? '', op: 'eq', val: last }] } }, steps: [{ id: uid('s'), do: 'set', target: TRIG, set: when ? [{ fid: when.id, how: 'now' }] : [] }] }; }
    default: return { trigger: null, steps: [] };
  }
}
