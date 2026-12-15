/**
 * 表格内容的转换：Univer 的 IWorkbookData 和 SheetJS 工作簿互转、纯文本、空工作簿。
 * 不依赖 Univer 的运行时实例，导入导出和搜索文本都在这里，组件只负责把它们接到会话上。
 */
import { CellValueType, CustomRangeType, HorizontalAlign, LocaleType, VerticalAlign, type ICellData, type IObjectMatrixPrimitiveType, type IStyleData, type IWorkbookData, type IWorksheetData } from '@univerjs/presets';
import * as XLSX from 'xlsx';
import { CONDITIONAL, FILTER, NOTE, VALIDATION } from './resources';
import { styledXlsx, type Extras, type Run } from './xlsx';
import { unesc } from './xml';

/** 保存的内容里 appVersion 要有值，Univer 保存时会换成它自己的版本号 */
const APP_VERSION = '1.0.3';
/** 新建工作簿的大小：A 到 Z 列、200 行。原来是 50 行 12 列，宽屏上格子只到屏幕一半，右边一大片空白（用户 2026-11-16） */
const EMPTY_ROWS = 200, EMPTY_COLS = 26;
/** Univer 的默认列宽、左边行号那一栏的宽度：算一张表铺开有多宽用 */
const COL_W = 88, ROW_HEADER_W = 46;

/** content 是不是一份 Univer 工作簿（不是就按空内容处理） */
export function isWorkbookData(c: unknown): c is IWorkbookData {
  return !!c && typeof c === 'object' && Array.isArray((c as IWorkbookData).sheetOrder) && typeof (c as IWorkbookData).sheets === 'object';
}

/** 空工作簿：一张 Sheet1 */
export function emptyWorkbook(id: string, name: string): IWorkbookData {
  return {
    id, name, appVersion: APP_VERSION, locale: LocaleType.ZH_CN, styles: {}, sheetOrder: ['sheet-01'],
    sheets: { 'sheet-01': { id: 'sheet-01', name: 'Sheet1', rowCount: EMPTY_ROWS, columnCount: EMPTY_COLS, cellData: {} } },
  };
}

/**
 * 打开时把每张表补到够大：至少 200 行、26 列；列加起来还没有屏幕宽的（列被拖窄了、屏幕特别宽）再接着补。
 * 只多出空的行列，不动格子；不算改动，下次有别的改动保存时一起存下。viewW 是要铺满的宽度（像素）。
 */
export function withRoom(data: IWorkbookData, viewW = 0): IWorkbookData {
  const sheets: IWorkbookData['sheets'] = {};
  for (const [id, sh] of Object.entries(data.sheets)) {
    const colW = sh.defaultColumnWidth || COL_W;
    let cols = Math.max(sh.columnCount ?? 0, EMPTY_COLS);
    let w = sh.rowHeader?.width ?? ROW_HEADER_W;
    for (let c = 0; c < cols && w < viewW; c++) { const d = sh.columnData?.[c]; w += d?.hd ? 0 : d?.w ?? colW; }
    if (w < viewW) cols += Math.min(Math.ceil((viewW - w) / colW), 200);
    sheets[id] = { ...sh, rowCount: Math.max(sh.rowCount ?? 0, EMPTY_ROWS), columnCount: cols };
  }
  return { ...data, sheets };
}

/**
 * 合并的格子没设过对齐的，左右、上下都居中：Univer 默认靠下，合并出来的高格子里字贴在最底下（用户 2026-11-16）。
 * 设过对齐的那个方向不动。导入的文件（样式带不过来）和以前存下的内容打开时用；在表格里点合并走 merge.ts。
 */
export function centerMerged(data: IWorkbookData): IWorkbookData {
  const sheets: IWorkbookData['sheets'] = {};
  for (const [id, sh] of Object.entries(data.sheets)) {
    sheets[id] = sh;
    if (!sh.mergeData?.length) continue;
    const cellData: IObjectMatrixPrimitiveType<ICellData> = { ...sh.cellData };
    let touched = false;
    for (const m of sh.mergeData) {
      const cell = cellData[m.startRow]?.[m.startColumn];
      const old = (typeof cell?.s === 'string' ? data.styles?.[cell.s] : cell?.s) as IStyleData | null | undefined;
      if (old?.ht && old.vt) continue;
      const s: IStyleData = { ...old, ht: old?.ht || HorizontalAlign.CENTER, vt: old?.vt || VerticalAlign.MIDDLE };
      cellData[m.startRow] = { ...cellData[m.startRow], [m.startColumn]: { ...cell, s } };
      touched = true;
    }
    if (touched) sheets[id] = { ...sh, cellData };
  }
  return { ...data, sheets };
}

/** 一个格子显示出来的文字：富文本取正文，布尔值写成 TRUE / FALSE */
export function cellText(cell: ICellData | null | undefined): string {
  if (!cell) return '';
  const rich = cell.p?.body?.dataStream;
  if (typeof rich === 'string') return rich.replace(/[\r\n]+$/, '').trim();
  if (cell.v === null || cell.v === undefined) return '';
  if (cell.t === CellValueType.BOOLEAN) return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.v).trim();
}

/** 给搜索和 AI 用的纯文本：每个工作表每一行的非空格子按行拼起来，多张表时加表名 */
export function plainOf(wb: IWorkbookData, limit = 50_000): string {
  const out: string[] = [];
  let n = 0;
  for (const id of wb.sheetOrder) {
    const sh = wb.sheets[id];
    if (!sh) continue;
    if (wb.sheetOrder.length > 1 && sh.name) out.push(`【${sh.name}】`);
    const cells = sh.cellData ?? {};
    for (const r of Object.keys(cells).map(Number).sort((a, b) => a - b)) {
      const row = cells[r] ?? {};
      const vals = Object.keys(row).map(Number).sort((a, b) => a - b).map((c) => cellText(row[c])).filter(Boolean);
      if (!vals.length) continue;
      const line = vals.join('\t');
      out.push(line);
      n += line.length + 1;
      if (n > limit) return out.join('\n').slice(0, limit);
    }
  }
  return out.join('\n').slice(0, limit);
}

/** 工作表里最后一个有内容的行号（没有内容时 -1） */
export function lastRowOf(sh: Partial<IWorksheetData> | undefined): number {
  let last = -1;
  const cells: IObjectMatrixPrimitiveType<ICellData> = sh?.cellData ?? {};
  for (const r of Object.keys(cells)) {
    const row: Record<number, ICellData | null | undefined> = cells[Number(r)] ?? {};
    if (Object.values(row).some((c) => c && (c.v !== null && c.v !== undefined || c.p || c.f))) last = Math.max(last, Number(r));
  }
  return last;
}

/* ---------- SheetJS → Univer（导入） ---------- */

/** SheetJS 的一个格子变成 Univer 的格子：值、类型、公式和数字格式 */
function cellFromSheetJS(cell: XLSX.CellObject): ICellData | null {
  let d: ICellData;
  switch (cell.t) {
    case 'n': d = { v: cell.v as number, t: CellValueType.NUMBER }; break;
    case 'b': d = { v: cell.v ? 1 : 0, t: CellValueType.BOOLEAN }; break;
    case 'd': d = { v: cell.w ?? String(cell.v), t: CellValueType.STRING }; break; // cellDates 关着，一般不会出现；真出现就按显示文字存
    case 'e': d = { v: cell.w ?? '#VALUE!', t: CellValueType.STRING }; break;
    case 's': d = { v: String(cell.v ?? ''), t: CellValueType.STRING }; break;
    default: return null; // 'z'：空的占位格
  }
  if (cell.f) d.f = '=' + cell.f;
  if (cell.z && typeof cell.z === 'string' && cell.z !== 'General') d.s = { n: { pattern: cell.z } };
  if (d.v === '' && !d.f) return null;
  return d;
}

/** 富文本的一格：带链接的格子只能这么存。runs 是几段不同的样子 */
function richCell(text: string, url: string | null, runs: Run[] = []): ICellData {
  const body = text.replace(/\r\n?|\n/g, '\r'), paragraphs = [...body].reduce<{ startIndex: number }[]>((a, ch, i) => { if (ch === '\r') a.push({ startIndex: i }); return a; }, []);
  return {
    v: text, t: CellValueType.STRING,
    p: {
      id: 'd', documentStyle: {},
      body: {
        dataStream: body + '\r\n', textRuns: runs, paragraphs: [...paragraphs, { startIndex: body.length }], sectionBreaks: [{ startIndex: body.length + 1 }],
        ...(url ? { customRanges: [{ startIndex: 0, endIndex: body.length - 1, rangeId: `link-${Math.random().toString(36).slice(2, 10)}`, rangeType: CustomRangeType.HYPERLINK, properties: { url } }] } : {}),
      },
    } as unknown as ICellData['p'],
  };
}
/** Excel 的链接：外面的网址照用；指向这份表格里的位置（#Sheet1!A1）换成 Univer 的写法 */
function linkUrl(target: string, ids: Map<string, string>): string | null {
  if (target[0] !== '#') return /^(https?|mailto|tel|ftp):/i.test(target) ? target : null;
  const m = /^#(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)/i.exec(target), sid = m ? ids.get((m[1]?.replace(/''/g, "'") ?? m[2]!).toLowerCase()) : undefined;
  return m && sid ? `#gid=${sid}&range=${m[3]}${m[4]}` : null;
}

/** SheetJS 解析出来的工作簿变成 Univer 的内容：格子的值、公式、合并、列宽行高、隐藏的表、链接、批注；extras 是 xlsx.ts 读出来的样式、冻结、下拉列表这些 */
export function fromSheetJS(wb: XLSX.WorkBook, id: string, name: string, extras: Extras | null = null): IWorkbookData {
  const ids = new Map(wb.SheetNames.map((sn, i) => [sn.toLowerCase(), `sheet-${String(i + 1).padStart(2, '0')}`]));
  const res: Record<string, Record<string, unknown>> = { [FILTER]: {}, [VALIDATION]: {}, [CONDITIONAL]: {}, [NOTE]: {} };
  const sheets: IWorkbookData['sheets'] = {};
  const sheetOrder: string[] = [];
  wb.SheetNames.forEach((sn, i) => {
    const ws = wb.Sheets[sn];
    if (!ws) return;
    const sid = `sheet-${String(i + 1).padStart(2, '0')}`;
    const cellData: IObjectMatrixPrimitiveType<ICellData> = {};
    let maxR = -1, maxC = -1;
    for (const k of Object.keys(ws)) {
      if (k[0] === '!') continue;
      const x = ws[k] as XLSX.CellObject, { r, c } = XLSX.utils.decode_cell(k);
      const note = x.c?.map((n) => n.t ?? '').join('\n').trim();
      if (note) ((res[NOTE]![sid] ??= {}) as Record<number, Record<number, unknown>>)[r] = { ...((res[NOTE]![sid] as Record<number, Record<number, unknown>>)[r]), [c]: { id: `note-${r}-${c}`, row: r, col: c, note, width: 180, height: 90 } };
      let d = cellFromSheetJS(x);
      if (!d) continue;
      const plain = typeof d.v === 'string' && !d.f, url = plain && x.l?.Target ? linkUrl(unesc(x.l.Target), ids) : null;
      const runs = plain && typeof x.r === 'string' && /<r[\s>]/.test(x.r) ? extras?.runs(x.r) ?? [] : [];
      if (url || runs.length) d = { ...richCell(String(d.v), url, runs), ...(d.s ? { s: d.s } : {}) };
      (cellData[r] ??= {})[c] = d;
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    }
    const mergeData = (ws['!merges'] ?? []).map((m) => ({ startRow: m.s.r, startColumn: m.s.c, endRow: m.e.r, endColumn: m.e.c }));
    for (const m of mergeData) { maxR = Math.max(maxR, m.endRow); maxC = Math.max(maxC, m.endColumn); }
    const columnData: IWorksheetData['columnData'] = {};
    (ws['!cols'] ?? []).forEach((c, ci) => { const w = c?.wpx ?? (c?.wch ? Math.round(c.wch * 7 + 5) : undefined); if (w) columnData[ci] = { w }; if (c?.hidden) columnData[ci] = { ...columnData[ci], hd: 1 }; });
    const rowData: IWorksheetData['rowData'] = {};
    (ws['!rows'] ?? []).forEach((r, ri) => { const h = r?.hpx ?? (r?.hpt ? Math.round(r.hpt * 4 / 3) : undefined); if (h) rowData[ri] = { h }; if (r?.hidden) rowData[ri] = { ...rowData[ri], hd: 1 }; });
    const hidden = wb.Workbook?.Sheets?.[i]?.Hidden ? 1 : 0;
    const ex = extras?.sheets[i];
    for (const [r, c, s] of ex?.cells ?? []) { const row = cellData[r] ??= {}; row[c] = { ...row[c], s }; }
    if (ex?.filter) res[FILTER]![sid] = ex.filter;
    if (ex?.valid) res[VALIDATION]![sid] = ex.valid;
    if (ex?.cond) res[CONDITIONAL]![sid] = ex.cond;
    sheets[sid] = {
      id: sid, name: sn, hidden,
      // 列宽行高 xlsx.ts 读得更准（SheetJS 把行高的「磅」当成像素，行会矮四分之一），读到了就用它的
      ...{ columnData, rowData }, ...ex?.sheet,
      rowCount: Math.max(maxR + 1 + 20, (ex?.sheet.rowCount ?? 0) + 20, EMPTY_ROWS), columnCount: Math.max(maxC + 1 + 4, (ex?.sheet.columnCount ?? 0) + 4, EMPTY_COLS),
      cellData, mergeData,
    };
    sheetOrder.push(sid);
  });
  if (!sheetOrder.length) return emptyWorkbook(id, name);
  const resources = Object.entries(res).filter(([, d]) => Object.keys(d).length).map(([n, d]) => ({ name: n, data: JSON.stringify(d) }));
  // 定义的名称：公式里会用到；_xlnm 开头的是打印区域这类 Excel 自己用的
  const names = (wb.Workbook?.Names ?? []).filter((n) => n.Name && n.Ref && !n.Name.startsWith('_xlnm') && !n.Ref.includes('#REF!')).map((n, i) => ({ id: `name-${i + 1}`, name: n.Name, formulaOrRefString: /^[^"(]*![$A-Z\d:]+$/i.test(n.Ref) ? n.Ref : '=' + n.Ref, localSheetId: n.Sheet !== undefined ? sheetOrder[n.Sheet] ?? ALL_SHEETS : ALL_SHEETS }));
  if (names.length) resources.push({ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify(Object.fromEntries(names.map((n) => [n.id, n]))) });
  const data: IWorkbookData = { id, name, appVersion: APP_VERSION, locale: LocaleType.ZH_CN, styles: extras?.styles ?? {}, sheetOrder, sheets, resources };
  return centerMerged(data);
}
/** 名称在整份表格里都能用时，Univer 写的是这个 */
const ALL_SHEETS = 'AllDefaultWorkbook';

/** 读一份 xlsx / xls / csv 的二进制。cellStyles 开着才会解析列宽行高（!cols / !rows） */
export function readSpreadsheet(buf: ArrayBuffer): XLSX.WorkBook {
  return XLSX.read(new Uint8Array(buf), { type: 'array', cellFormula: true, cellNF: true, cellDates: false, cellStyles: true });
}

/* ---------- Univer → SheetJS（导出） ---------- */

/** 格子的数字格式：样式可以是内联对象，也可以是 styles 表里的编号 */
function patternOf(cell: ICellData, styles: IWorkbookData['styles']): string | undefined {
  const s = typeof cell.s === 'string' ? styles[cell.s] : cell.s;
  const p = (s as IStyleData | null | undefined)?.n?.pattern;
  return p && p !== 'General' ? p : undefined;
}

function cellToSheetJS(cell: ICellData | null | undefined, styles: IWorkbookData['styles']): XLSX.CellObject | null {
  if (!cell) return null;
  const rich = cell.p?.body?.dataStream;
  let out: XLSX.CellObject;
  if (typeof rich === 'string') out = { t: 's', v: rich.replace(/[\r\n]+$/, '') };
  else if (cell.v === null || cell.v === undefined) { if (!cell.f) return null; out = { t: 's', v: '' }; }
  else if (cell.t === CellValueType.BOOLEAN) out = { t: 'b', v: !!cell.v };
  else if (typeof cell.v === 'number' && cell.t !== CellValueType.STRING && cell.t !== CellValueType.FORCE_STRING) out = { t: 'n', v: cell.v };
  else if (typeof cell.v === 'boolean') out = { t: 'b', v: cell.v };
  else out = { t: 's', v: String(cell.v) };
  // 共享公式（只有 si 没有 f）的格子要按偏移推公式，这里只导出算好的值
  if (typeof cell.f === 'string' && cell.f.startsWith('=')) out.f = cell.f.slice(1);
  const z = patternOf(cell, styles);
  if (z) out.z = z;
  return out;
}

/** 一张 Univer 工作表变成 SheetJS 工作表（导出 csv 用，只有值） */
export function sheetToSheetJS(sh: Partial<IWorksheetData>, styles: IWorkbookData['styles']): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {};
  let maxR = -1, maxC = -1;
  const cells: IObjectMatrixPrimitiveType<ICellData> = sh.cellData ?? {};
  for (const r of Object.keys(cells)) {
    const row: Record<number, ICellData | null | undefined> = cells[Number(r)] ?? {};
    for (const [c, cell] of Object.entries(row)) {
      const x = cellToSheetJS(cell, styles);
      if (!x) continue;
      ws[XLSX.utils.encode_cell({ r: Number(r), c: Number(c) })] = x;
      maxR = Math.max(maxR, Number(r));
      maxC = Math.max(maxC, Number(c));
    }
  }
  for (const m of sh.mergeData ?? []) { maxR = Math.max(maxR, m.endRow); maxC = Math.max(maxC, m.endColumn); }
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(maxR, 0), c: Math.max(maxC, 0) } });
  if (sh.mergeData?.length) ws['!merges'] = sh.mergeData.map((m) => ({ s: { r: m.startRow, c: m.startColumn }, e: { r: m.endRow, c: m.endColumn } }));
  const cols = Object.entries(sh.columnData ?? {}).filter(([, c]) => c?.w || c?.hd);
  if (cols.length) { const arr: XLSX.ColInfo[] = []; for (const [i, c] of cols) arr[Number(i)] = { ...(c?.w ? { wpx: c.w } : {}), ...(c?.hd ? { hidden: true } : {}) }; ws['!cols'] = arr; }
  const rows = Object.entries(sh.rowData ?? {}).filter(([, r]) => r?.h || r?.hd);
  if (rows.length) { const arr: XLSX.RowInfo[] = []; for (const [i, r] of rows) arr[Number(i)] = { ...(r?.h ? { hpx: r.h } : {}), ...(r?.hd ? { hidden: true } : {}) }; ws['!rows'] = arr; }
  return ws;
}

/** 导出成 xlsx 的二进制，带样式、冻结、下拉列表、条件格式、筛选、批注、链接（xlsx.ts） */
export async function xlsxBlob(data: IWorkbookData): Promise<Blob> {
  return new Blob([await styledXlsx(data) as Uint8Array<ArrayBuffer>], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** 当前工作表导出成 csv：带 BOM，Excel 打开中文不乱码 */
export function csvBlob(data: IWorkbookData, sheetId: string): Blob {
  const sh = data.sheets[sheetId] ?? data.sheets[data.sheetOrder[0]] ?? {};
  const csv = XLSX.utils.sheet_to_csv(sheetToSheetJS(sh, data.styles));
  return new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
}
