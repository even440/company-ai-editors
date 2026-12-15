/**
 * 插件存的东西（筛选、下拉列表、条件格式、备注、图片、表格样式）在内容里怎么放。链接不在这里：Univer 把它存在格子的富文本里。
 * Univer 把它们放在 IWorkbookData.resources：[{ name, data }]，data 是一整段 JSON 文字。多人合并（bridge 的 merge3）按键、按编号合，
 * 遇到一整段文字只能整段取一边——甲加下拉列表、乙同时加备注，后保存的会把先保存的整个冲掉。
 * 所以存进内容、交给合并之前拆开（data 变成对象，resources 和条件格式补上编号 id），装进 Univer 之前再拼回去。
 * 只拆认识的这几种；Univer 自己的别的资源（名称、保护范围……）还是文字，只补编号（有一项没编号，整个数组就没法按项合并）。拆开过的、没拆开的（以前的内容）都认。
 */
import type { IWorkbookData } from '@univerjs/presets';

export const FILTER = 'SHEET_FILTER_PLUGIN', VALIDATION = 'SHEET_DATA_VALIDATION_PLUGIN', CONDITIONAL = 'SHEET_CONDITIONAL_FORMATTING_PLUGIN',
  NOTE = 'SHEET_NOTE_PLUGIN', DRAWING = 'SHEET_DRAWING_PLUGIN', TABLE = 'SHEET_TABLE_PLUGIN';
/** 表格样式用的配色（按编号放在一张大对象里） */
const THEME = 'SHEET_RANGE_THEME_MODEL_PLUGIN';
const KNOWN = new Set([FILTER, VALIDATION, CONDITIONAL, NOTE, DRAWING, TABLE, THEME]);

type Json = Record<string, unknown>;
interface Res { id?: string; name: string; data: unknown }
const isObj = (x: unknown): x is Json => !!x && typeof x === 'object' && !Array.isArray(x);

/** 没有内容的资源：Univer 每个插件都会存一份空的，不写进内容（不然每份老表格一打开、一合并就显得「变了」） */
function empty(x: unknown): boolean {
  if (x === null || x === undefined || x === '') return true;
  if (Array.isArray(x)) return x.length === 0;
  return isObj(x) && Object.values(x).every(empty);
}

/** 每张表一份的资源：{ 表编号: 数据 } */
function eachSheet(data: unknown, f: (v: unknown) => unknown): unknown {
  return isObj(data) ? Object.fromEntries(Object.entries(data).map(([k, v]) => [k, f(v)])) : data;
}

/** 条件格式的规则编号叫 cfId、筛选的列叫 colId，合并只认 id：拆开时补上，拼回去时去掉 */
const addIds = (list: unknown, key: string) => Array.isArray(list) ? list.map((r) => isObj(r) ? { ...r, id: String(r[key]) } : r) : list;
const dropIds = (list: unknown) => Array.isArray(list) ? list.map((r) => { if (!isObj(r)) return r; const { id: _id, ...rest } = r; return rest; }) : list;

/** Univer 存下来的 → 放进内容的 */
export function unpackResources(data: IWorkbookData): IWorkbookData {
  const out: Res[] = [];
  for (const r of (data.resources ?? []) as Res[]) {
    if (!KNOWN.has(r.name)) {
      // 没内容的不留：Univer 有时存成 {}、有时是空字，两边一比就成了「变了」，别人改一个格子也会把整张表重建
      if (!/^\s*(\{\s*\}|\[\s*\])?\s*$/.test(typeof r.data === 'string' ? r.data : JSON.stringify(r.data) ?? '')) out.push({ ...r, id: r.name });
      continue;
    }
    let d: unknown = r.data;
    if (typeof d === 'string') { try { d = d ? JSON.parse(d) : null; } catch { out.push({ ...r, id: r.name }); continue; } }
    if (empty(d)) continue;
    if (r.name === CONDITIONAL) d = eachSheet(d, (v) => addIds(v, 'cfId'));
    if (r.name === FILTER) d = eachSheet(d, (v) => isObj(v) && v.filterColumns ? { ...v, filterColumns: addIds(v.filterColumns, 'colId') } : v);
    out.push({ id: r.name, name: r.name, data: d });
  }
  return { ...data, resources: out as unknown as IWorkbookData['resources'] };
}

/** 图片的前后顺序是一串编号，没法按项合并：合并后补上对方新加的、去掉已经没有的 */
function fixOrder(v: unknown): unknown {
  if (!isObj(v) || !isObj(v.data)) return v;
  const ids = Object.keys(v.data), old = Array.isArray(v.order) ? v.order.filter((x): x is string => typeof x === 'string' && ids.includes(x)) : [];
  return { ...v, order: [...new Set([...old, ...ids])] };
}

/** 内容里的 → 交给 Univer 的 */
export function packResources(data: IWorkbookData): IWorkbookData {
  if (!data.resources) return data;
  const resources = (data.resources as unknown as Res[]).map((r) => {
    if (typeof r.data === 'string') return { name: r.name, data: r.data };
    let d = r.data;
    if (r.name === CONDITIONAL) d = eachSheet(d, dropIds);
    if (r.name === FILTER) d = eachSheet(d, (v) => isObj(v) && v.filterColumns ? { ...v, filterColumns: dropIds(v.filterColumns) } : v);
    if (r.name === DRAWING) d = eachSheet(d, fixOrder);
    return { name: r.name, data: JSON.stringify(d) };
  });
  return { ...data, resources };
}

/** 取一种资源拆开的数据（导出用）；没有时是 null */
export function resourceOf(data: IWorkbookData, name: string): Json | null {
  const r = ((data.resources ?? []) as unknown as Res[]).find((x) => x.name === name);
  if (!r) return null;
  try { const d: unknown = typeof r.data === 'string' ? JSON.parse(r.data || 'null') : r.data; return isObj(d) ? d : null; } catch { return null; }
}
