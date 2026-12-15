/**
 * xlsx 里 SheetJS 社区版不管的那些：字体、颜色、边框、对齐、换行、冻结、网格线、工作表颜色、下拉列表和数据验证、条件格式、筛选条件、图标集……
 * 原来导入导出只带值、公式和数字格式，一份排好版的 Excel 进来就成了白底黑字，导出去也一样（用户 2026-12-15：「请参考 lark 补充完善」「先优化表格」）。
 * - 导出 styledXlsx：文件的外壳、合并、链接、批注让 SheetJS 写，格子和样式表自己写，再把上面那些插进工作表的 XML 里（jszip 本来就是依赖）；
 * - 导入 readExtras：值、公式、链接、批注还是 SheetJS 读（convert.ts），这里把样式那些读出来盖上去。读坏了只丢样式，不影响内容。
 * 没做：图片、Excel 的「表格」样式（套用表格格式）、图表、页面设置。
 */
import type { ICellData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/presets';
import * as XLSX from 'xlsx';
import { CONDITIONAL, FILTER, NOTE, VALIDATION, resourceOf } from './resources';
import { all, attrs, esc, kid, kids, parseXml, type El } from './xml';

type Style = IStyleData;
type Styles = IWorkbookData['styles'];
interface Area { startRow: number; endRow: number; startColumn: number; endColumn: number }
type Obj = Record<string, unknown>;

const MAX_ROW = 1_048_575, MAX_COL = 16_383;
/** 一张表里只有样式、没有内容的格子最多带这么多：有人给整列一百万行都刷了底色 */
const MAX_BLANK = 200_000;
const DEFINED = 'SHEET_DEFINED_NAME_PLUGIN';
const BORDERS = ['none', 'thin', 'hair', 'dotted', 'dashed', 'dashDot', 'dashDotDot', 'double', 'medium', 'mediumDashed', 'mediumDashDot', 'mediumDashDotDot', 'slantDashDot', 'thick'];
const SIDES = [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']] as const;
const HALIGN = ['', 'left', 'center', 'right', 'justify', 'justify', 'distributed'], VALIGN = ['', 'top', 'center', 'bottom'];

/** Excel 自带的数字格式编号（文件里只写编号、不写格式） */
const FORMATS: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy/m/d', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy/m/d h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

const at = (r: number, c: number) => XLSX.utils.encode_cell({ r, c });
const areaText = (a: Area) => {
  const s = { r: fin(a.startRow, 0), c: fin(a.startColumn, 0) }, e = { r: fin(a.endRow, MAX_ROW), c: fin(a.endColumn, MAX_COL) };
  return s.r === e.r && s.c === e.c ? at(s.r, s.c) : `${at(s.r, s.c)}:${at(e.r, e.c)}`;
};
/** 选整行、整列存下来的范围，行列号可能是 NaN（存成 JSON 是 null） */
const fin = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
function areaOf(ref: string): Area | null {
  const m = /^\$?([A-Z]{1,3})?\$?(\d+)?(?::\$?([A-Z]{1,3})?\$?(\d+)?)?$/i.exec(ref.trim());
  if (!m || !m[1] && !m[2]) return null;
  const col = (x: string | undefined, d: number) => (x ? XLSX.utils.decode_col(x.toUpperCase()) : d), row = (x: string | undefined, d: number) => (x ? Number(x) - 1 : d);
  const two = ref.includes(':');
  return { startRow: row(m[2], 0), startColumn: col(m[1], 0), endRow: row(two ? m[4] : m[2], MAX_ROW), endColumn: col(two ? m[3] : m[1], MAX_COL) };
}
const areasOf = (sqref: string | undefined) => (sqref ?? '').split(/\s+/).filter(Boolean).map(areaOf).filter((x): x is Area => !!x);

/* ---------- 公式 ---------- */

/** 共享公式（Univer 只在第一格存公式，别的格子存编号 si）：把公式里的相对引用挪过去。引号里的字、表名不动 */
export function shiftFormula(f: string, dr: number, dc: number): string {
  if (!dr && !dc) return f;
  const cell = (ca: string, c: string, ra: string, r: string) => {
    const nc = ca ? XLSX.utils.decode_col(c.toUpperCase()) : XLSX.utils.decode_col(c.toUpperCase()) + dc, nr = ra ? Number(r) : Number(r) + dr;
    return nc < 0 || nr < 1 || nc > MAX_COL || nr > MAX_ROW + 1 ? '#REF!' : ca + XLSX.utils.encode_col(nc) + ra + nr;
  };
  return f.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((part, i) => i % 2 ? part : part
    .replace(/(?<![\w.$])(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\w(.!])|(?<![\w.$:])(\$?)(\d+):(\$?)(\d+)(?![\w(.!])|(?<![\w.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(.!])/gi, (m, a1, c1, a2, c2, b1, r1, b2, r2, ca, c, ra, r) => {
      if (c !== undefined) return cell(ca, c, ra, r);
      if (c1 !== undefined) { const x = (abs: string, k: string) => abs + (abs ? k : XLSX.utils.encode_col(Math.max(0, XLSX.utils.decode_col(k.toUpperCase()) + dc))); return `${x(a1, c1)}:${x(a2, c2)}`; }
      if (r1 !== undefined) { const x = (abs: string, k: string) => abs + (abs ? k : Math.max(1, Number(k) + dr)); return `${x(b1, r1)}:${x(b2, r2)}`; }
      return m;
    })).join('');
}
/** Univer 里带工作簿编号的引用（'[编号]Sheet1'!A1）去掉编号，写到 Excel 里才认 */
const plainFormula = (f: string) => f.replace(/^=/, '').replace(/'\[[^\]]*\]([^']*)'!/g, "'$1'!").replace(/\[[^\]]*\]([\w.]+)!/g, '$1!');

/* ---------- 颜色 ---------- */

const CSS: Record<string, string> = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500' };
/** #abc、#aabbcc、rgb()、rgba() → AARRGGBB；认不出来是 null */
export function argb(c: string | null | undefined | void): string | null {
  if (!c) return null;
  const s = c.trim().toLowerCase();
  if (CSS[s]) return 'FF' + CSS[s];
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return 'FF' + [...m[1]!].map((x) => x + x).join('').toUpperCase();
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m) return 'FF' + m[1]!.toUpperCase();
  m = /^rgba?\(([^)]*)\)$/.exec(s);
  if (!m) return null;
  const n = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (n.length < 3 || n[3] === 0 || n.slice(0, 3).some((x) => !Number.isFinite(x))) return null;
  return 'FF' + n.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('').toUpperCase();
}
/** Excel 的 64 个老编号颜色 */
const BASE8 = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF';
const INDEXED = `${BASE8} ${BASE8} 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333`.split(' ');
const THEME = 'FFFFFF 000000 E7E6E6 44546A 4472C4 ED7D31 A5A5A5 FFC000 5B9BD5 70AD47 0563C1 954F72'.split(' ');

/** 主题色的深浅（tint）：按亮度往黑或往白调，和 Excel 一样 */
function tinted(hex: string, tint: number): string {
  if (!tint) return hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0, h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2;
  const [p, q, t] = (h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]) as [number, number, number];
  return [p, q, t].map((v) => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/* ========== 导出 ========== */

const rgbEl = (tag: string, c: string | null | undefined | void) => { const x = argb(c); return x ? `<${tag} rgb="${x}"/>` : ''; };
/** 编号从 0 起、一样的只留一份的清单 */
class Pool { list: string[] = []; private map = new Map<string, number>(); add(x: string) { let i = this.map.get(x); if (i === undefined) { i = this.list.length; this.list.push(x); this.map.set(x, i); } return i; } }

/** Univer 的默认样子（Arial 11、靠下），样式表第 0 个用它 */
const BASE: Style = { ff: 'Arial', fs: 11 };

class StyleBook {
  fonts = new Pool(); fills = new Pool(); borders = new Pool(); xfs = new Pool(); dxfs = new Pool();
  private fmts = new Map<string, number>();
  constructor() { this.fills.add('<fill><patternFill patternType="none"/></fill>'); this.fills.add('<fill><patternFill patternType="gray125"/></fill>'); this.id({}); }

  /** rPr 是富文本里一段字的样式，和样式表里的 font 内容一样，但先后顺序不同（顺序错了 Excel 说文件坏了） */
  font(s: Style, tag: 'font' | 'rPr' = 'font', size = true): string {
    const line = `${s.bl ? '<b/>' : ''}${s.it ? '<i/>' : ''}${s.st?.s ? '<strike/>' : ''}`, u = s.ul?.s ? `<u${s.ul.t === 7 ? ' val="double"' : ''}/>` : '';
    const va = s.va === 2 || s.va === 3 ? `<vertAlign val="${s.va === 2 ? 'subscript' : 'superscript'}"/>` : '', sz = size ? `<sz val="${s.fs || BASE.fs}"/>` : '', cl = rgbEl('color', s.cl?.rgb), name = esc(s.ff || BASE.ff);
    return tag === 'rPr' ? `<rPr><rFont val="${name}"/>${line}${cl}${sz}${u}${va}</rPr>` : `<font>${line}${u}${va}${sz}${cl}${size ? `<name val="${name}"/>` : ''}</font>`;
  }
  private border(s: Style): string {
    const tag: string[] = [], bd = (s.bd ?? {}) as Record<string, { s?: number; cl?: { rgb?: string | null } } | null | undefined>;
    for (const [k, n] of SIDES) { const b = bd[k]; tag.push(b?.s ? `<${n} style="${BORDERS[b.s] ?? 'thin'}">${rgbEl('color', b.cl?.rgb) || '<color auto="1"/>'}</${n}>` : `<${n}/>`); }
    const down = bd.tl_br, up = bd.bl_tr, dg = down?.s ? down : up?.s ? up : null;
    tag.push(dg ? `<diagonal style="${BORDERS[dg.s!] ?? 'thin'}">${rgbEl('color', dg.cl?.rgb) || '<color auto="1"/>'}</diagonal>` : '<diagonal/>');
    return `<border${down?.s ? ' diagonalDown="1"' : ''}${up?.s ? ' diagonalUp="1"' : ''}>${tag.join('')}</border>`;
  }
  private align(s: Style): string {
    const a: string[] = [], h = HALIGN[s.ht ?? 0], v = VALIGN[s.vt ?? 0];
    if (h) a.push(`horizontal="${h}"`);
    if (v && v !== 'bottom') a.push(`vertical="${v}"`);
    if (s.tb === 3) a.push('wrapText="1"');
    if (s.tr?.v) a.push('textRotation="255"');
    else if (s.tr?.a) { const r = Math.max(-90, Math.min(90, Math.round(s.tr.a))); a.push(`textRotation="${r < 0 ? -r : 90 + r}"`); }
    const pad = h === 'right' ? s.pd?.r : s.pd?.l, indent = h === 'left' || h === 'right' ? Math.round(((pad ?? 0) - 2) / INDENT) : 0;
    if (indent > 0) a.push(`indent="${Math.min(indent, 250)}"`);
    return a.length ? `<alignment ${a.join(' ')}/>` : '';
  }
  private fmt(p: string | undefined): number {
    if (!p || /^general$/i.test(p)) return 0;
    for (const [id, x] of Object.entries(FORMATS)) if (x === p) return Number(id);
    let id = this.fmts.get(p);
    if (!id) { id = 164 + this.fmts.size; this.fmts.set(p, id); }
    return id;
  }
  /** 一种样式在 cellXfs 里的编号 */
  id(s: Style): number {
    const f = this.fonts.add(this.font(s)), bg = argb(s.bg?.rgb), fill = bg ? this.fills.add(`<fill><patternFill patternType="solid"><fgColor rgb="${bg}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const b = this.borders.add(this.border(s)), n = this.fmt(s.n?.pattern), al = this.align(s);
    return this.xfs.add(`<xf numFmtId="${n}" fontId="${f}" fillId="${fill}" borderId="${b}" xfId="0"${n ? ' applyNumberFormat="1"' : ''}${f ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${b ? ' applyBorder="1"' : ''}${al ? ` applyAlignment="1">${al}</xf>` : '/>'}`);
  }
  /** 条件格式用的样式 */
  dxf(s: Style | undefined): number {
    const bg = argb(s?.bg?.rgb), font = s ? this.font(s, 'font', false) : '';
    return this.dxfs.add(`<dxf>${font && font !== '<font></font>' ? font : ''}${bg ? `<fill><patternFill patternType="solid"><fgColor rgb="${bg}"/><bgColor rgb="${bg}"/></patternFill></fill>` : ''}</dxf>`);
  }
  xml(): string {
    const l = (tag: string, p: string[]) => `<${tag} count="${p.length}">${p.join('')}</${tag}>`;
    const nf = [...this.fmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${nf.length ? l('numFmts', nf) : ''}${l('fonts', this.fonts.list)}${l('fills', this.fills.list)}${l('borders', this.borders.list)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${l('cellXfs', this.xfs.list)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${l('dxfs', this.dxfs.list)}</styleSheet>`;
  }
}
/** 一级缩进差不多这么多像素 */
const INDENT = 9;

const styleOf = (s: unknown, styles: Styles): Style | null => ((typeof s === 'string' ? styles?.[s] : s) as Style | null | undefined) ?? null;
/** 富文本的正文：去掉末尾的段落标记和占位的控制字符，换行统一成 \n */
// eslint-disable-next-line no-control-regex
const richText = (x: string) => x.replace(/\r?\n$/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');

/** 一格的链接：外面的网址，或者这份表格里的位置（#gid=表编号&range=A1） */
function linkOf(cell: ICellData | null | undefined, data: IWorkbookData, names: Map<string, string>): string | null {
  for (const r of cell?.p?.body?.customRanges ?? []) {
    const url = (r.properties as Obj | undefined)?.url;
    if (typeof url !== 'string' || !url) continue;
    if (url[0] !== '#') return url;
    const q = new URLSearchParams(url.slice(1)), gid = q.get('gid'), name = gid ? names.get(gid) : undefined, range = q.get('range');
    if (name) return `#'${name.replace(/'/g, "''")}'!${range || 'A1'}`;
  }
  return null;
}

interface Out { name: string; sh: Partial<IWorksheetData>; sid: string }

function sheetDataXml(sh: Partial<IWorksheetData>, styles: Styles, book: StyleBook): string {
  const cells = (sh.cellData ?? {}) as Record<number, Record<number, ICellData | null>>, rows = (sh.rowData ?? {}) as Record<number, { h?: number; ah?: number; ia?: number; hd?: number; s?: unknown } | undefined>;
  const cols = (sh.columnData ?? {}) as Record<number, { s?: unknown } | undefined>, base = styleOf(sh.defaultStyle, styles) ?? {};
  const ids = new Map<string, number>();
  // 同一个样式编号、同一行同一列的底子，合出来的都一样：记下来，十万格不用每格重新拼
  const idOf = (r: number, c: number, s: unknown) => {
    const rs = rows[r]?.s, cs = cols[c]?.s, key = typeof s === 'object' && s || typeof rs === 'object' && rs || typeof cs === 'object' && cs ? '' : `${s ?? ''}|${rs ?? ''}|${cs ?? ''}`;
    let id = key ? ids.get(key) : undefined;
    if (id === undefined) { id = book.id({ ...base, ...styleOf(cs, styles), ...styleOf(rs, styles), ...styleOf(s, styles) }); if (key) ids.set(key, id); }
    return id;
  };
  // 共享公式的第一格在哪
  const shared = new Map<string, [string, number, number]>();
  for (const r of Object.keys(cells)) for (const [c, x] of Object.entries(cells[Number(r)] ?? {})) if (x?.si && x.f && !shared.has(x.si)) shared.set(x.si, [x.f, Number(r), Number(c)]);
  const out: string[] = [], nums = [...new Set([...Object.keys(cells), ...Object.keys(rows)].map(Number))].filter((r) => r >= 0 && r <= MAX_ROW).sort((a, b) => a - b);
  for (const r of nums) {
    const row = cells[r] ?? {}, info = rows[r], cs: string[] = [];
    for (const c of Object.keys(row).map(Number).sort((a, b) => a - b)) {
      const x = row[c];
      if (!x || c > MAX_COL) continue;
      const s = idOf(r, c, x.s), head = `<c r="${at(r, c)}"${s ? ` s="${s}"` : ''}`, rich = x.p?.body?.dataStream;
      let f = typeof x.f === 'string' && x.f[0] === '=' ? x.f : '';
      if (!f && x.si) { const m = shared.get(x.si); if (m) f = shiftFormula(m[0], r - m[1], c - m[2]); }
      const fx = f ? `<f>${esc(plainFormula(f))}</f>` : '';
      if (typeof rich === 'string' && !f) { cs.push(`${head} t="inlineStr"><is>${runs(x, styleOf(x.s, styles) ?? {}, base, book)}</is></c>`); continue; }
      if (x.v === null || x.v === undefined || x.v === '') { if (f) cs.push(`${head}>${fx}</c>`); else if (s) cs.push(`${head}/>`); continue; }
      if (x.t === 3 || typeof x.v === 'boolean') cs.push(`${head} t="b">${fx}<v>${x.v && x.v !== 'FALSE' ? 1 : 0}</v></c>`);
      else if (typeof x.v === 'number' && x.t !== 1 && x.t !== 4) cs.push(`${head}>${fx}<v>${x.v}</v></c>`);
      else if (f) cs.push(/^#(?:N\/A|REF!|DIV\/0!|VALUE!|NAME\?|NUM!|NULL!)$/.test(String(x.v)) ? `${head} t="e">${fx}<v>${esc(x.v)}</v></c>` : `${head} t="str">${fx}<v>${esc(x.v)}</v></c>`);
      else cs.push(`${head} t="inlineStr"><is><t xml:space="preserve">${esc(x.v)}</t></is></c>`);
    }
    const h = info?.ia === 0 ? info.h : info?.ah ?? info?.h, rs = info?.s ? book.id({ ...base, ...styleOf(info.s, styles) }) : 0;
    if (!cs.length && !h && !info?.hd && !rs) continue;
    out.push(`<row r="${r + 1}"${rs ? ` s="${rs}" customFormat="1"` : ''}${h ? ` ht="${round(h * 0.75)}" customHeight="1"` : ''}${info?.hd ? ' hidden="1"' : ''}>${cs.join('')}</row>`);
  }
  return `<sheetData>${out.join('')}</sheetData>`;
}
const round = (x: number) => Math.round(x * 100) / 100;

/** 富文本：一格里几段字样子不一样 */
function runs(cell: ICellData, own: Style, base: Style, book: StyleBook): string {
  const body = cell.p!.body!, text = body.dataStream, t = (x: string) => `<t xml:space="preserve">${esc(richText(x + '\r\n'))}</t>`;
  const list = (body.textRuns ?? []).filter((r) => r.ts && Object.keys(r.ts).length && r.ed > r.st).sort((a, b) => a.st - b.st);
  if (!list.length) return `<t xml:space="preserve">${esc(richText(text))}</t>`;
  const out: string[] = [], end = text.replace(/\r?\n$/, '').length, add = (a: number, b: number, ts?: Style) => { if (b > a) out.push(`<r>${book.font({ ...base, ...own, ...ts }, 'rPr')}${t(text.slice(a, b))}</r>`); };
  let p = 0;
  for (const r of list) { add(p, Math.min(r.st, end)); add(Math.max(p, r.st), Math.min(r.ed, end), r.ts as Style); p = Math.max(p, r.ed); }
  add(p, end);
  return out.join('');
}

/* ---- 下拉列表、数据验证 ---- */

interface Rule { uid: string; type: string; operator?: string; formula1?: string; formula2?: string; ranges: Area[]; showDropDown?: boolean; allowBlank?: boolean; errorStyle?: number; showErrorMessage?: boolean; error?: string; errorTitle?: string; showInputMessage?: boolean; prompt?: string; promptTitle?: string }
const DAY = 86_400_000, EPOCH = Date.UTC(1899, 11, 30);
const dateText = (n: number) => new Date(EPOCH + Math.round(n * DAY)).toISOString().slice(0, 10);
const listOf = (f: string): string[] => { try { const a: unknown = JSON.parse(f); if (Array.isArray(a)) return a.map(String).filter(Boolean); } catch { /* 以前的写法：逗号隔开 */ } return f.split(',').map((x) => x.trim()).filter(Boolean); };

function validationsXml(rules: Rule[], lists: string[][]): string {
  const out: string[] = [];
  for (const r of rules) {
    const sqref = (r.ranges ?? []).map(areaText).join(' ');
    if (!sqref) continue;
    let type = r.type, f1 = r.formula1 ?? '', f2 = r.formula2 ?? '', extra = '';
    if (type === 'list' || type === 'listMultiple') {
      // Excel 没有多选的下拉列表：当单选的，格子里已经选了几项的不报错
      if (type === 'listMultiple') extra = ' showErrorMessage="0"';
      type = 'list'; f2 = '';
      if (f1[0] !== '=') {
        const opts = listOf(f1), joined = opts.join(',');
        if (!opts.length) continue;
        // 选项里有逗号、加起来超过 255 个字的 Excel 放不进公式里：放到一张隐藏的工作表上引用过去
        if (opts.some((x) => /[,"]/.test(x)) || joined.length > 250) { lists.push(opts); const c = XLSX.utils.encode_col(lists.length - 1); f1 = `='${LISTS}'!$${c}$1:$${c}$${opts.length}`; } else f1 = `="${joined}"`;
      }
    } else if (type === 'checkbox') { const a = f1 && f1[0] !== '=' ? f1 : 'TRUE', b = f2 && f2[0] !== '=' ? f2 : 'FALSE'; type = 'list'; f1 = `="${a.replace(/[",]/g, '')},${b.replace(/[",]/g, '')}"`; f2 = ''; } else if (type === 'date') {
      const d = (x: string) => { if (!x || x[0] === '=') return x; const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(x); return m ? String((Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) - EPOCH) / DAY) : x; };
      f1 = d(f1); f2 = d(f2);
    } else if (!['whole', 'decimal', 'textLength', 'custom'].includes(type)) continue;
    if (!f1) continue;
    const op = type === 'list' || type === 'custom' || !r.operator || r.operator === 'between' ? '' : ` operator="${r.operator}"`;
    const txt = (k: 'errorTitle' | 'error' | 'promptTitle' | 'prompt', n: number) => (r[k] ? ` ${k}="${esc(r[k]!.slice(0, n))}"` : '');
    out.push(`<dataValidation type="${type}"${r.errorStyle === 1 ? '' : ` errorStyle="${r.errorStyle === 0 ? 'information' : 'warning'}"`}${op}${r.allowBlank === false ? '' : ' allowBlank="1"'}${type === 'list' && r.showDropDown === false ? ' showDropDown="1"' : ''}${r.showInputMessage || r.prompt ? ' showInputMessage="1"' : ''}${extra || (r.showErrorMessage === false ? '' : ' showErrorMessage="1"')}${txt('errorTitle', 32)}${txt('error', 224)}${txt('promptTitle', 32)}${txt('prompt', 254)} sqref="${sqref}"><formula1>${esc(plainFormula(f1))}</formula1>${f2 && /[bB]etween$/.test(r.operator ?? 'between') ? `<formula2>${esc(plainFormula(f2))}</formula2>` : ''}</dataValidation>`);
  }
  return out.length ? `<dataValidations count="${out.length}">${out.join('')}</dataValidations>` : '';
}
/** 放长选项的那张隐藏工作表 */
const LISTS = '_options';

/* ---- 条件格式 ---- */

interface Cond { cfId: string; ranges: Area[]; stopIfTrue?: boolean; rule: Obj & { type: string; subType?: string; operator?: string; value?: unknown; style?: Style; config?: unknown } }
interface Val { type?: string; value?: number | string }
/** 「今天」「上周」这些在 Excel 里另外要一条等价的公式，没有它旧版本不认 */
const PERIOD: Record<string, string> = {
  today: 'FLOOR(@,1)=TODAY()', yesterday: 'FLOOR(@,1)=TODAY()-1', tomorrow: 'FLOOR(@,1)=TODAY()+1', last7Days: 'AND(TODAY()-FLOOR(@,1)<=6,FLOOR(@,1)<=TODAY())',
  thisMonth: 'AND(MONTH(@)=MONTH(TODAY()),YEAR(@)=YEAR(TODAY()))', lastMonth: 'AND(MONTH(@)=MONTH(EDATE(TODAY(),0-1)),YEAR(@)=YEAR(EDATE(TODAY(),0-1)))', nextMonth: 'AND(MONTH(@)=MONTH(EDATE(TODAY(),0+1)),YEAR(@)=YEAR(EDATE(TODAY(),0+1)))',
  thisWeek: 'AND(TODAY()-ROUNDDOWN(@,0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(@,0)-TODAY()<=7-WEEKDAY(TODAY()))', lastWeek: 'AND(TODAY()-ROUNDDOWN(@,0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(@,0)<(WEEKDAY(TODAY())+7))', nextWeek: 'AND(ROUNDDOWN(@,0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN(@,0)-TODAY()<(15-WEEKDAY(TODAY())))',
};
const cfvo = (v: Val | undefined, extra = '') => `<cfvo type="${v?.type ?? 'num'}"${v?.value === undefined || v.type === 'min' || v.type === 'max' ? '' : ` val="${esc(v.type === 'formula' ? plainFormula(String(v.value)) : v.value)}"`}${extra}/>`;

function condXml(rules: Cond[], book: StyleBook): string {
  const out: string[] = [];
  rules.forEach((x, i) => {
    const areas = x.ranges ?? [], sqref = areas.map(areaText).join(' '), first = areas[0], r = x.rule;
    if (!sqref || !first) return;
    const a1 = at(fin(first.startRow, 0), fin(first.startColumn, 0)), tail = ` priority="${i + 1}"${x.stopIfTrue ? ' stopIfTrue="1"' : ''}`, put = (type: string, at2: string, inner: string, style = true) => out.push(`<conditionalFormatting sqref="${sqref}"><cfRule type="${type}"${style ? ` dxfId="${book.dxf(r.style)}"` : ''}${tail}${at2}>${inner}</cfRule></conditionalFormatting>`);
    const f = (s: unknown) => `<formula>${esc(s)}</formula>`, num = (v: unknown) => (typeof v === 'string' && v[0] === '=' ? plainFormula(v) : String(v ?? 0)), str = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    if (r.type === 'colorScale') {
      let c = [...((r.config ?? []) as { index: number; color: string; value: Val }[])].sort((a, b) => a.index - b.index);
      if (c.length < 2) return;
      if (c.length > 3) c = [c[0]!, c[Math.floor(c.length / 2)]!, c[c.length - 1]!];
      put('colorScale', '', `<colorScale>${c.map((k) => cfvo(k.value)).join('')}${c.map((k) => `<color rgb="${argb(k.color) ?? 'FFFFFFFF'}"/>`).join('')}</colorScale>`, false);
    } else if (r.type === 'dataBar') {
      const c = r.config as { min: Val; max: Val; positiveColor: string } | undefined;
      if (c) put('dataBar', '', `<dataBar${r.isShowValue === false ? ' showValue="0"' : ''}>${cfvo(c.min)}${cfvo(c.max)}<color rgb="${argb(c.positiveColor) ?? 'FF638EC6'}"/></dataBar>`, false);
    } else if (r.type === 'iconSet') {
      const c = (r.config ?? []) as { operator: string; value: Val; iconType: string; iconId: string }[], set = c[0]?.iconType;
      // Excel 一组图标只能是同一套（混着挑的写不出来），从小到大排，第一档没有下限；3Stars、3Triangles、5Boxes 是新版才有的另一种写法，老写法里没有
      if (!set || c.some((k) => k.iconType !== set) || Number(set[0]) !== c.length || /Stars|Triangles|Boxes/.test(set)) return;
      const reverse = c[0]!.iconId !== '0', up = [...c].reverse();
      put('iconSet', '', `<iconSet iconSet="${set}"${r.isShowValue === false ? ' showValue="0"' : ''}${reverse ? ' reverse="1"' : ''}>${up.map((_, k) => (k === 0 ? '<cfvo type="percent" val="0"/>' : cfvo(up[k]!.value, up[k]!.operator === 'greaterThan' ? ' gte="0"' : ''))).join('')}</iconSet>`, false);
    } else switch (r.subType) {
      case 'duplicateValues': case 'uniqueValues': put(r.subType, '', ''); break;
      case 'number': {
        const v = Array.isArray(r.value) ? r.value : [r.value];
        put('cellIs', ` operator="${r.operator}"`, v.slice(0, /etween/.test(r.operator ?? '') ? 2 : 1).map((k) => f(num(k))).join('')); break;
      }
      case 'formula': put('expression', '', f(plainFormula(String(r.value ?? '')))); break;
      case 'rank': put('top10', `${r.isPercent ? ' percent="1"' : ''}${r.isBottom ? ' bottom="1"' : ''} rank="${Number(r.value) || 10}"`, ''); break;
      case 'average': {
        const o = r.operator ?? '';
        if (/^(greater|less)/.test(o)) put('aboveAverage', `${o[0] === 'l' ? ' aboveAverage="0"' : ''}${/Equal$/.test(o) ? ' equalAverage="1"' : ''}`, ''); break;
      }
      case 'timePeriod': if (PERIOD[r.operator ?? '']) put('timePeriod', ` timePeriod="${r.operator}"`, f(PERIOD[r.operator!]!.replace(/@/g, a1))); break;
      case 'text': {
        const v = String(r.value ?? ''), o = r.operator ?? '', t = ` operator="${o === 'notContainsText' ? 'notContains' : o}" text="${esc(v)}"`;
        if (o === 'containsText') put(o, t, f(`NOT(ISERROR(SEARCH(${str(v)},${a1})))`));
        else if (o === 'notContainsText') put(o, t, f(`ISERROR(SEARCH(${str(v)},${a1}))`));
        else if (o === 'beginsWith') put(o, t, f(`LEFT(${a1},${v.length})=${str(v)}`));
        else if (o === 'endsWith') put(o, t, f(`RIGHT(${a1},${v.length})=${str(v)}`));
        else if (o === 'equal' || o === 'notEqual') put('cellIs', ` operator="${o}"`, f(str(v)));
        else if (o === 'containsBlanks') put(o, '', f(`LEN(TRIM(${a1}))=0`));
        else if (o === 'notContainsBlanks') put(o, '', f(`LEN(TRIM(${a1}))>0`));
        else if (o === 'containsErrors') put(o, '', f(`ISERROR(${a1})`));
        else if (o === 'notContainsErrors') put(o, '', f(`NOT(ISERROR(${a1}))`));
        break;
      }
      default:
    }
  });
  return out.join('');
}

/* ---- 筛选 ---- */

interface Filter { ref: Area; filterColumns?: { colId: number; filters?: { blank?: boolean; filters?: string[] }; customFilters?: { and?: number; customFilters: { val: string | number; operator?: string }[] } }[]; cachedFilteredOut?: number[] }
function filterXml(f: Filter): string {
  const cols = (f.filterColumns ?? []).map((c) => {
    // Univer 的列号从表的第一列数起，Excel 从筛选范围的第一列数起
    const id = c.colId - f.ref.startColumn;
    if (id < 0) return '';
    if (c.filters) return `<filterColumn colId="${id}"><filters${c.filters.blank ? ' blank="1"' : ''}>${(c.filters.filters ?? []).map((v) => `<filter val="${esc(v)}"/>`).join('')}</filters></filterColumn>`;
    if (c.customFilters?.customFilters?.length) return `<filterColumn colId="${id}"><customFilters${c.customFilters.and ? ' and="1"' : ''}>${c.customFilters.customFilters.map((v) => `<customFilter${v.operator && v.operator !== 'equal' ? ` operator="${v.operator}"` : ''} val="${esc(v.val)}"/>`).join('')}</customFilters></filterColumn>`;
    return '';
  }).join('');
  return `<autoFilter ref="${areaText(f.ref)}"${cols ? `>${cols}</autoFilter>` : '/>'}`;
}

/** Excel 的表名最多 31 个字，不能有 [ ] : * ? / \，也不能重复 */
export function sheetName(name: string, used: Set<string>): string {
  let base = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) { const suffix = ` (${i++})`; n = base.slice(0, 31 - suffix.length) + suffix; }
  used.add(n.toLowerCase());
  return n;
}

const per = <T,>(data: IWorkbookData, res: string, sid: string): T | undefined => resourceOf(data, res)?.[sid] as T | undefined;

/** 整份内容导出成带样式的 xlsx */
export async function styledXlsx(data: IWorkbookData): Promise<Uint8Array> {
  const used = new Set<string>([LISTS]), book = new StyleBook(), lists: string[][] = [];
  const sheets: Out[] = data.sheetOrder.filter((sid) => data.sheets[sid]).map((sid) => ({ sid, sh: data.sheets[sid]!, name: sheetName(data.sheets[sid]!.name ?? sid, used) }));
  if (!sheets.length) sheets.push({ sid: '', sh: {}, name: 'Sheet1' });
  const names = new Map(sheets.map((x) => [x.sid, x.name]));
  const parts = sheets.map(({ sid, sh }) => {
    const filter = per<Filter>(data, FILTER, sid), rowData = { ...sh.rowData } as NonNullable<IWorksheetData['rowData']>;
    // 筛掉的行在 Excel 里就是隐藏的行
    for (const r of filter?.cachedFilteredOut ?? []) rowData[r] = { ...rowData[r], hd: 1 };
    return { filter, cells: sheetDataXml({ ...sh, rowData }, data.styles, book), cond: condXml(per<Cond[]>(data, CONDITIONAL, sid) ?? [], book), valid: validationsXml(per<Rule[]>(data, VALIDATION, sid) ?? [], lists) };
  });
  // 长选项放在最后一张隐藏的表里，每条规则一列
  if (lists.length) {
    const cellData: Record<number, Record<number, ICellData>> = {};
    lists.forEach((l, c) => l.forEach((v, r) => { (cellData[r] ??= {})[c] = { v, t: 1 }; }));
    sheets.push({ sid: LISTS, name: LISTS, sh: { cellData, hidden: 1 } });
    parts.push({ filter: undefined, cells: sheetDataXml({ cellData }, {}, book), cond: '', valid: '' });
  }

  // 外壳：SheetJS 只拿到有链接、有批注的格子，合并、工作表名字、隐藏、定义的名称
  const wb = XLSX.utils.book_new();
  for (const { sid, sh, name } of sheets) {
    const ws: XLSX.WorkSheet = {};
    let maxR = 0, maxC = 0;
    for (const [r, row] of Object.entries((sh.cellData ?? {}) as Record<string, Record<string, ICellData | null>>)) for (const [c, x] of Object.entries(row ?? {})) {
      maxR = Math.max(maxR, +r); maxC = Math.max(maxC, +c);
      const url = linkOf(x, data, names);
      if (url) ws[at(+r, +c)] = { t: 's', v: '-', l: { Target: url } };
    }
    for (const row of Object.values(per<Record<string, Record<string, { row: number; col: number; note: string }>>>(data, NOTE, sid) ?? {})) for (const n of Object.values(row ?? {})) {
      if (!n?.note) continue;
      const k = at(n.row, n.col), cell = (ws[k] ??= { t: 's', v: '-' }) as XLSX.CellObject;
      const c: XLSX.Comments = [{ a: '', t: n.note }];
      c.hidden = true; // 平时收着，鼠标移上去才显示
      cell.c = c; maxR = Math.max(maxR, n.row); maxC = Math.max(maxC, n.col);
    }
    for (const m of sh.mergeData ?? []) { maxR = Math.max(maxR, m.endRow); maxC = Math.max(maxC, m.endColumn); }
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
    if (sh.mergeData?.length) ws['!merges'] = sh.mergeData.map((m) => ({ s: { r: m.startRow, c: m.startColumn }, e: { r: m.endRow, c: m.endColumn } }));
    const filter = per<Filter>(data, FILTER, sid);
    if (filter?.ref) ws['!autofilter'] = { ref: areaText(filter.ref) };
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const defined = Object.values(resourceOf(data, DEFINED) ?? {}) as { name?: string; formulaOrRefString?: string; localSheetId?: string }[];
  wb.Workbook = {
    Sheets: sheets.map(({ sh }) => ({ Hidden: sh.hidden ? 1 : 0 })),
    Names: defined.filter((n) => n?.name && n.formulaOrRefString).map((n) => { const i = sheets.findIndex((s) => s.sid === n.localSheetId); return { Name: n.name!, Ref: plainFormula(n.formulaOrRefString!), ...(i >= 0 ? { Sheet: i } : {}) }; }),
  };

  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
  for (const [i, { sh }] of sheets.entries()) {
    const path = `xl/worksheets/sheet${i + 1}.xml`, p = parts[i]!;
    let x = (await zip.file(path)!.async('string')).replace(/<sheetPr\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetPr>)/, '');
    const tab = argb(sh.tabColor), fz = sh.freeze, xs = fz?.xSplit ?? 0, ys = fz?.ySplit ?? 0, zoom = Math.round((sh.zoomRatio ?? 1) * 100);
    const pane = xs > 0 || ys > 0 ? `<pane${xs > 0 ? ` xSplit="${xs}"` : ''}${ys > 0 ? ` ySplit="${ys}"` : ''} topLeftCell="${at(Math.max(ys, fz?.startRow ?? 0), Math.max(xs, fz?.startColumn ?? 0))}" activePane="${xs > 0 ? ys > 0 ? 'bottomRight' : 'topRight' : 'bottomLeft'}" state="frozen"/>` : '';
    const base = styleOf(sh.defaultStyle, data.styles) ?? {}, cols = Object.entries(sh.columnData ?? {}).map(([c, d]) => [Number(c), d] as const).filter(([c, d]) => c <= MAX_COL && (d?.w || d?.hd || d?.s)).sort((a, b) => a[0] - b[0]);
    const colW = sh.defaultColumnWidth || 88;
    const view = `<sheetViews><sheetView${sh.showGridlines === 0 ? ' showGridLines="0"' : ''}${i === 0 ? ' tabSelected="1"' : ''}${zoom !== 100 ? ` zoomScale="${Math.max(10, Math.min(400, zoom))}"` : ''} workbookViewId="0"${pane ? `>${pane}</sheetView>` : '/>'}</sheetViews><sheetFormatPr defaultColWidth="${round(colW / 7)}" defaultRowHeight="${round((sh.defaultRowHeight || 24) * 0.75)}" customHeight="1"/>`
      + (cols.length ? `<cols>${cols.map(([c, d]) => `<col min="${c + 1}" max="${c + 1}" width="${round((d?.w || colW) / 7)}"${d?.s ? ` style="${book.id({ ...base, ...styleOf(d.s, data.styles) })}"` : ''} customWidth="1"${d?.hd ? ' hidden="1"' : ''}/>`).join('')}</cols>` : '');
    // 工作表里各段的先后顺序是规定死的，放错了 Excel 会说文件坏了
    const a = x.indexOf('<sheetViews'), end = /<\/sheetData>|<sheetData\/>/.exec(x)!, b = end.index + end[0].length;
    const tailAt = x.slice(b).search(/<(?:hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|ignoredErrors|drawing|legacyDrawing|tableParts|extLst)\b|<\/worksheet>/) + b;
    x = x.slice(0, a) + view + p.cells + x.slice(b, tailAt) + p.cond + p.valid + x.slice(tailAt).replace(/<ignoredErrors>[\s\S]*?<\/ignoredErrors>/, '');
    if (tab) x = x.replace('<dimension', `<sheetPr><tabColor rgb="${tab}"/></sheetPr><dimension`);
    if (p.filter?.ref) x = x.replace(/<autoFilter\b[^>]*?\/>/, () => filterXml(p.filter!));
    zip.file(path, x);
  }
  zip.file('xl/styles.xml', book.xml());
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/* ========== 导入 ========== */

/** 一张工作表里 SheetJS 读不出来的那些 */
export interface SheetExtras {
  sheet: Partial<IWorksheetData>;
  /** 格子的样式编号：[行, 列, 编号] */
  cells: [number, number, string][];
  filter?: Filter; cond?: Cond[]; valid?: Rule[];
}
export interface Run { st: number; ed: number; ts: Style }
export interface Extras { styles: Record<string, Style>; sheets: SheetExtras[]; /** 一格里几段字样子不一样：SheetJS 给的是那一段原文 XML */ runs: (xml: string) => Run[] }

const INTERVALS = new Set(['between', 'notBetween', 'equal', 'notEqual', 'greaterThan', 'greaterThanOrEqual', 'lessThan', 'lessThanOrEqual']);
const on = (e: El | undefined) => !!e && !/^(0|false|none)$/i.test(e.a.val ?? '1');
const yes = (x: string | undefined) => x === '1' || x === 'true';
let seq = 0;
const newId = () => `x${Date.now().toString(36)}${(seq++).toString(36)}`;

/** 读 xlsx 的样式、冻结、下拉列表这些；不是 xlsx（csv、老的 xls）、读不出来时是 null */
export async function readExtras(buf: ArrayBuffer): Promise<Extras | null> {
  const head = new Uint8Array(buf.slice(0, 2));
  if (head[0] !== 0x50 || head[1] !== 0x4b) return null;
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buf), text = async (p: string) => (await zip.file(p)?.async('string')) ?? '';
  const rels = async (part: string) => {
    const dir = part.replace(/[^/]*$/, ''), m = new Map<string, { path: string; type: string }>();
    for (const r of all(parseXml(await text(`${dir}_rels/${part.slice(dir.length)}.rels`)), 'Relationship')) {
      const t = r.a.Target ?? '', bits: string[] = [];
      for (const s of (t[0] === '/' ? t.slice(1) : dir + t).split('/')) { if (s === '..') bits.pop(); else if (s !== '.') bits.push(s); }
      m.set(r.a.Id ?? '', { path: bits.join('/'), type: (r.a.Type ?? '').replace(/^.*\//, '') });
    }
    return m;
  };
  const main = [...(await rels('')).values()].find((r) => r.type === 'officeDocument')?.path ?? 'xl/workbook.xml', wr = await rels(main);
  const byType = (t: string) => [...wr.values()].find((r) => r.type === t)?.path ?? '';
  const S = new StyleReader(parseXml(await text(byType('styles') || 'xl/styles.xml')), parseXml(await text(byType('theme') || 'xl/theme/theme1.xml')));
  const sheets: SheetExtras[] = [];
  for (const s of all(parseXml(await text(main)), 'sheet')) {
    const path = wr.get(s.a.id ?? '')?.path;
    sheets.push(path ? readSheet(await text(path), S) : { sheet: {}, cells: [] });
  }
  const runs = (xml: string) => {
    let n = 0;
    return kids(parseXml(xml), 'r').map((r) => {
      const { ...ts } = S.font(kid(r, 'rPr')), st = n;
      n += kid(r, 't')?.t.replace(/\r\n?/g, '\n').length ?? 0;
      if (ts.ff === S.base.ff) delete ts.ff;
      if (ts.fs === S.base.fs) delete ts.fs;
      return { st, ed: n, ts };
    }).filter((r) => r.ed > r.st && Object.keys(r.ts).length);
  };
  return { styles: S.used, sheets, runs };
}

class StyleReader {
  used: Record<string, Style> = {};
  private theme: string[]; private fonts: El[]; private fills: El[]; private borders: El[]; private xfs: El[]; private dxfs: El[];
  private fmts = new Map<number, string>(); private cache = new Map<number, string>();
  /** 整份文件的默认字体：放到工作表的默认样式上，不用每个格子都写一遍 */
  base: Style;
  constructor(doc: El, theme: El) {
    const root = kid(doc, 'styleSheet'), colors = kid(all(theme, 'themeElements')[0], 'clrScheme')?.c.map((c) => (c.c[0]?.a.val && c.c[0].n === 'srgbClr' ? c.c[0].a.val : c.c[0]?.a.lastClr) ?? '000000');
    // 主题里先深后浅，编号里先浅后深：前两对要换过来
    this.theme = colors && colors.length >= 12 ? [colors[1]!, colors[0]!, colors[3]!, colors[2]!, ...colors.slice(4)] : THEME;
    this.fonts = kids(kid(root, 'fonts'), 'font'); this.fills = kids(kid(root, 'fills'), 'fill'); this.borders = kids(kid(root, 'borders'), 'border');
    this.xfs = kids(kid(root, 'cellXfs'), 'xf'); this.dxfs = kids(kid(root, 'dxfs'), 'dxf');
    for (const f of kids(kid(root, 'numFmts'), 'numFmt')) this.fmts.set(Number(f.a.numFmtId), f.a.formatCode ?? '');
    const f = this.font(this.fonts[Number(this.xfs[0]?.a.fontId ?? 0)]);
    this.base = { ...(f.ff ? { ff: f.ff } : {}), ...(f.fs ? { fs: f.fs } : {}) };
  }
  color(e: El | undefined): string | undefined {
    if (!e) return undefined;
    let hex: string | undefined;
    if (e.a.rgb) hex = e.a.rgb.slice(-6);
    else if (e.a.theme !== undefined) hex = this.theme[Number(e.a.theme)];
    else if (e.a.indexed !== undefined) hex = INDEXED[Number(e.a.indexed)];
    return hex && /^[0-9a-f]{6}$/i.test(hex) ? '#' + tinted(hex.toUpperCase(), Number(e.a.tint) || 0).toLowerCase() : undefined;
  }
  font(f: El | undefined): Style {
    const s: Style = {}, cl = this.color(kid(f, 'color')), name = (kid(f, 'name') ?? kid(f, 'rFont'))?.a.val, sz = Number(kid(f, 'sz')?.a.val), va = kid(f, 'vertAlign')?.a.val, u = kid(f, 'u');
    if (name) s.ff = name;
    if (sz) s.fs = sz;
    if (on(kid(f, 'b'))) s.bl = 1;
    if (on(kid(f, 'i'))) s.it = 1;
    if (on(u)) s.ul = { s: 1, ...(/^double/.test(u!.a.val ?? '') ? { t: 7 } : {}) };
    if (on(kid(f, 'strike'))) s.st = { s: 1 };
    if (cl && cl !== '#000000') s.cl = { rgb: cl };
    if (va === 'subscript') s.va = 2;
    if (va === 'superscript') s.va = 3;
    return s;
  }
  private fill(f: El | undefined, dxf = false): Style {
    const p = kid(f, 'patternFill'), g = kid(f, 'gradientFill');
    const c = g ? this.color(all(g, 'color')[0]) : !p || p.a.patternType === 'none' || !dxf && (!p.a.patternType || p.a.patternType === 'gray125') ? undefined
      : dxf ? this.color(kid(p, 'bgColor')) ?? this.color(kid(p, 'fgColor')) : this.color(kid(p, 'fgColor'));
    return c ? { bg: { rgb: c } } : {};
  }
  private border(b: El | undefined): Style {
    const bd: Record<string, unknown> = {}, side = (e: El | undefined) => { const s = BORDERS.indexOf(e?.a.style ?? 'none'); return s > 0 ? { s, cl: { rgb: this.color(kid(e, 'color')) ?? '#000000' } } : null; };
    for (const [k, n] of SIDES) { const x = side(kid(b, n) ?? kid(b, n === 'left' ? 'start' : n === 'right' ? 'end' : n)); if (x) bd[k] = x; }
    const d = side(kid(b, 'diagonal'));
    if (d && yes(b?.a.diagonalDown)) bd.tl_br = d;
    if (d && yes(b?.a.diagonalUp)) bd.bl_tr = d;
    return Object.keys(bd).length ? { bd: bd as Style['bd'] } : {};
  }
  private align(a: El | undefined): Style {
    const s: Style = {}, h = a?.a.horizontal, v = a?.a.vertical, r = Number(a?.a.textRotation) || 0, n = Number(a?.a.indent) || 0;
    if (h) { const i = HALIGN.indexOf(h === 'centerContinuous' ? 'center' : h === 'fill' ? 'left' : h); if (i > 0) s.ht = i; }
    if (v) { const i = VALIGN.indexOf(v); if (i > 0) s.vt = i; }
    if (yes(a?.a.wrapText)) s.tb = 3;
    if (r === 255) s.tr = { a: 0, v: 1 }; else if (r) s.tr = { a: r <= 90 ? -r : r - 90 };
    if (n) s.pd = h === 'right' ? { r: 2 + n * INDENT } : { l: 2 + n * INDENT };
    return s;
  }
  /** cellXfs 里第 i 个：返回样式编号，和默认一样时是空字 */
  id(i: number): string {
    const old = this.cache.get(i);
    if (old !== undefined) return old;
    const xf = this.xfs[i], fmt = Number(xf?.a.numFmtId) || 0, pattern = this.fmts.get(fmt) ?? FORMATS[fmt];
    const s: Style = xf ? { ...this.font(this.fonts[Number(xf.a.fontId) || 0]), ...this.fill(this.fills[Number(xf.a.fillId) || 0]), ...this.border(this.borders[Number(xf.a.borderId) || 0]), ...this.align(kid(xf, 'alignment')), ...(pattern && !/^general$/i.test(pattern) ? { n: { pattern } } : {}) } : {};
    if (s.ff === this.base.ff) delete s.ff;
    if (s.fs === this.base.fs) delete s.fs;
    const id = Object.keys(s).length ? `x${i}` : '';
    if (id) this.used[id] = s;
    this.cache.set(i, id);
    return id;
  }
  dxf(i: string | undefined): Style { const d = i === undefined ? undefined : this.dxfs[Number(i)]; const { ff: _f, fs: _s, ...font } = this.font(kid(d, 'font')); return { ...font, ...this.fill(kid(d, 'fill'), true) }; }
}

function readSheet(src: string, S: StyleReader): SheetExtras {
  const from = src.search(/<(?:\w+:)?sheetData\b/), close = /<\/(?:\w+:)?sheetData>/.exec(src), dataXml = from >= 0 && close ? src.slice(from, close.index) : '';
  const root = parseXml(dataXml ? src.slice(0, from) + src.slice(close!.index + close![0].length) : src).c.find((x) => x.n === 'worksheet');
  const rowData: Record<number, Obj> = {}, cells: [number, number, string][] = [];
  let maxR = 0, maxC = 0, blanks = 0, row = -1, col = -1;
  // 格子一张表可能有几十万个：不建树，一个标签一个标签地扫
  for (const m of dataXml.matchAll(/<(?:\w+:)?(row|c)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const a = attrs(m[2]!);
    if (m[1] === 'row') {
      row = a.r ? Number(a.r) - 1 : row + 1; col = -1;
      const d: Obj = {};
      if (a.ht) { d.h = Math.round(Number(a.ht) / 0.75); if (yes(a.customHeight)) d.ia = 0; }
      if (yes(a.hidden)) d.hd = 1;
      if (yes(a.customFormat) && a.s) { const id = S.id(Number(a.s)); if (id) d.s = id; }
      if (Object.keys(d).length) rowData[row] = d;
      continue;
    }
    const p = a.r ? XLSX.utils.decode_cell(a.r) : { r: row, c: col + 1 };
    col = p.c;
    const id = a.s ? S.id(Number(a.s)) : '';
    if (!id || m[3] && blanks++ > MAX_BLANK) continue;
    cells.push([p.r, p.c, id]);
    if (p.r > maxR) maxR = p.r;
    if (p.c > maxC) maxC = p.c;
  }

  const sheet: Partial<IWorksheetData> = { defaultStyle: S.base }, fmt = kid(root, 'sheetFormatPr'), view = kid(kid(root, 'sheetViews'), 'sheetView'), pane = kid(view, 'pane');
  if (Number(fmt?.a.defaultRowHeight)) sheet.defaultRowHeight = Math.round(Number(fmt!.a.defaultRowHeight) / 0.75);
  // Excel 没写默认列宽时是 8 个字宽加两边的空：64 像素
  sheet.defaultColumnWidth = Math.round((Number(fmt?.a.defaultColWidth) || 64 / 7) * 7);
  const columnData: Record<number, Obj> = {};
  const cols = kids(kid(root, 'cols'), 'col');
  for (const c of cols) { const min = Number(c.a.min) - 1, max = Number(c.a.max) - 1; if (max - min < 200) maxC = Math.max(maxC, max); }
  for (const c of cols) {
    const d: Obj = {}, s = c.a.style ? S.id(Number(c.a.style)) : '';
    if (c.a.width && !yes(c.a.hidden)) d.w = Math.round(Number(c.a.width) * 7);
    if (yes(c.a.hidden)) d.hd = 1;
    if (s) d.s = s;
    // 「到最后一列」的那种写法（1～16384）只铺到用得着的地方
    if (Object.keys(d).length) for (let i = Number(c.a.min) - 1; i <= Math.min(Number(c.a.max) - 1, Math.max(maxC, 25)); i++) columnData[i] = d;
  }
  sheet.columnData = columnData as IWorksheetData['columnData']; sheet.rowData = rowData as IWorksheetData['rowData'];
  sheet.rowCount = maxR + 1; sheet.columnCount = maxC + 1;
  if (view && /^(0|false)$/.test(view.a.showGridLines ?? '')) sheet.showGridlines = 0;
  if (view && yes(view.a.rightToLeft)) sheet.rightToLeft = 1;
  if (Number(view?.a.zoomScale)) sheet.zoomRatio = Number(view!.a.zoomScale) / 100;
  if (pane && /^frozen/.test(pane.a.state ?? '')) {
    const xs = Number(pane.a.xSplit) || 0, ys = Number(pane.a.ySplit) || 0;
    // 滚到哪里不带过来：从冻结线后面第一行、第一列开始显示
    if (xs || ys) sheet.freeze = { xSplit: xs, ySplit: ys, startRow: ys || -1, startColumn: xs || -1 };
  }
  const tab = S.color(kid(kid(root, 'sheetPr'), 'tabColor'));
  if (tab) sheet.tabColor = tab;

  const out: SheetExtras = { sheet, cells };
  const af = kid(root, 'autoFilter'), ref = af?.a.ref ? areaOf(af.a.ref) : null;
  if (ref) {
    const hidden: number[] = [];
    const filterColumns = kids(af, 'filterColumn').map((c) => {
      const colId = ref.startColumn + Number(c.a.colId), f = kid(c, 'filters'), cu = kid(c, 'customFilters');
      // 按日期分组的（dateGroupItem）、前十名、按颜色的这里表达不了，不带
      if (f && !kid(f, 'dateGroupItem')) return { colId, filters: { ...(yes(f.a.blank) ? { blank: true } : {}), filters: kids(f, 'filter').map((x) => x.a.val ?? '') } };
      if (cu) return { colId, customFilters: { ...(yes(cu.a.and) ? { and: 1 } : {}), customFilters: kids(cu, 'customFilter').map((x) => ({ val: x.a.val ?? '', ...(x.a.operator ? { operator: x.a.operator } : {}) })) } };
      return null;
    }).filter((x) => !!x);
    // 有筛选条件时，范围里隐藏的行算「筛掉的」，清除筛选就回来；没有条件时照旧是人自己隐藏的
    if (filterColumns.length) for (let r = ref.startRow + 1; r <= Math.min(ref.endRow, maxR + 1); r++) if (rowData[r]?.hd) { hidden.push(r); delete rowData[r]!.hd; }
    out.filter = { ref, filterColumns, cachedFilteredOut: hidden };
  }
  const valid = all(root, 'dataValidation').map(readRule).filter((x): x is Rule => !!x), cond = readCond(root, S);
  if (valid.length) out.valid = valid;
  if (cond.length) out.cond = cond;
  return out;
}

function readRule(e: El): Rule | null {
  const a = e.a, f = (n: string) => { const x = kid(e, n); return (x ? kid(x, 'f')?.t || x.t : '').trim(); }, ranges = areasOf(a.sqref ?? kid(e, 'sqref')?.t);
  let f1 = f('formula1'), f2 = f('formula2');
  if (!ranges.length || !f1 || !a.type || !['list', 'whole', 'decimal', 'textLength', 'date', 'custom'].includes(a.type)) return null;
  const val = (x: string) => (!x || x !== '' && Number.isFinite(Number(x)) ? x : '=' + x);
  if (a.type === 'list') { f1 = f1[0] === '"' ? JSON.stringify(f1.slice(1, -1).replace(/""/g, '"').split(',').map((x) => x.trim()).filter(Boolean)) : '=' + f1; f2 = ''; } else if (a.type === 'date') { const d = (x: string) => (x && Number.isFinite(Number(x)) ? dateText(Number(x)) : val(x)); f1 = d(f1); f2 = d(f2); } else if (a.type === 'custom') { f1 = '=' + f1; f2 = ''; } else { f1 = val(f1); f2 = val(f2); }
  const r: Rule = { uid: newId(), type: a.type, ranges, formula1: f1, allowBlank: yes(a.allowBlank), showErrorMessage: yes(a.showErrorMessage), errorStyle: a.errorStyle === 'warning' ? 2 : a.errorStyle === 'information' ? 0 : 1 };
  if (f2) r.formula2 = f2;
  // Excel 的 showDropDown="1" 意思是「不显示」箭头
  if (a.type === 'list') r.showDropDown = !yes(a.showDropDown); else if (a.type !== 'custom') r.operator = a.operator && INTERVALS.has(a.operator) ? a.operator : 'between';
  if (a.error) r.error = a.error;
  if (a.errorTitle) r.errorTitle = a.errorTitle;
  if (a.prompt) { r.prompt = a.prompt; r.showInputMessage = yes(a.showInputMessage); }
  if (a.promptTitle) r.promptTitle = a.promptTitle;
  return r;
}

function readCond(root: El | undefined, S: StyleReader): Cond[] {
  const out: (Cond & { p: number })[] = [], val = (e: El | undefined): Val => ({ type: e?.a.type === 'autoMin' ? 'min' : e?.a.type === 'autoMax' ? 'max' : e?.a.type ?? 'num', ...(e?.a.val !== undefined ? { value: e.a.type === 'formula' ? '=' + e.a.val : Number.isFinite(Number(e.a.val)) ? Number(e.a.val) : '=' + e.a.val } : {}) });
  // 只认老写法：新写法（extLst 里的 x14）是补充说明，老写法里都有一份基本的
  for (const g of kids(root, 'conditionalFormatting')) for (const e of kids(g, 'cfRule')) {
    const ranges = areasOf(g.a.sqref), a = e.a, f = kids(e, 'formula').map((x) => x.t.trim()), style = S.dxf(a.dxfId), hi = (x: Obj) => ({ type: 'highlightCell', style, ...x });
    const num = (x: string | undefined) => (x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Number(x) : '=' + (x ?? '0'));
    let rule: Cond['rule'] | null = null;
    switch (a.type) {
      case 'duplicateValues': case 'uniqueValues': rule = hi({ subType: a.type }); break;
      case 'cellIs': {
        const text = /^"((?:[^"]|"")*)"$/.exec(f[0] ?? '');
        if (text && (a.operator === 'equal' || a.operator === 'notEqual')) rule = hi({ subType: 'text', operator: a.operator, value: text[1]!.replace(/""/g, '"') });
        else if (INTERVALS.has(a.operator ?? '')) rule = hi({ subType: 'number', operator: a.operator, value: /etween/.test(a.operator!) ? [num(f[0]), num(f[1])] : num(f[0]) });
        break;
      }
      case 'expression': if (f[0]) rule = hi({ subType: 'formula', value: '=' + f[0] }); break;
      case 'top10': rule = hi({ subType: 'rank', isBottom: yes(a.bottom), isPercent: yes(a.percent), value: Number(a.rank) || 10 }); break;
      case 'aboveAverage': rule = hi({ subType: 'average', operator: (/^(0|false)$/.test(a.aboveAverage ?? '') ? 'lessThan' : 'greaterThan') + (yes(a.equalAverage) ? 'OrEqual' : '') }); break;
      case 'timePeriod': if (a.timePeriod && PERIOD[a.timePeriod]) rule = hi({ subType: 'timePeriod', operator: a.timePeriod }); break;
      case 'containsText': case 'notContainsText': case 'beginsWith': case 'endsWith': rule = hi({ subType: 'text', operator: a.type, value: a.text ?? '' }); break;
      case 'containsBlanks': case 'notContainsBlanks': case 'containsErrors': case 'notContainsErrors': rule = hi({ subType: 'text', operator: a.type }); break;
      case 'colorScale': { const x = kid(e, 'colorScale'), v = kids(x, 'cfvo'), c = kids(x, 'color'); if (v.length >= 2 && v.length === c.length) rule = { type: 'colorScale', config: v.map((k, i) => ({ index: i, color: S.color(c[i]) ?? '#ffffff', value: val(k) })) }; break; }
      case 'dataBar': { const x = kid(e, 'dataBar'), v = kids(x, 'cfvo'); if (v.length === 2) rule = { type: 'dataBar', isShowValue: !/^(0|false)$/.test(x!.a.showValue ?? ''), config: { min: val(v[0]), max: val(v[1]), isGradient: true, positiveColor: S.color(kid(x, 'color')) ?? '#638ec6', nativeColor: '#ff5f5f' } }; break; }
      case 'iconSet': {
        const x = kid(e, 'iconSet'), v = kids(x, 'cfvo'), set = x?.a.iconSet ?? '3TrafficLights1', n = v.length;
        if (n >= 3 && n === Number(set[0])) rule = { type: 'iconSet', isShowValue: !/^(0|false)$/.test(x!.a.showValue ?? ''), config: v.map((_, i) => { const hiFirst = v[n - 1 - i]!, last = i === n - 1; return { iconType: set, iconId: String(yes(x!.a.reverse) ? n - 1 - i : i), operator: last ? 'lessThanOrEqual' : /^(0|false)$/.test(hiFirst.a.gte ?? '') ? 'greaterThan' : 'greaterThanOrEqual', value: last ? { type: 'num', value: Number.MAX_SAFE_INTEGER } : val(hiFirst) }; }) };
        break;
      }
      default:
    }
    if (rule && ranges.length) out.push({ cfId: newId(), ranges, stopIfTrue: yes(a.stopIfTrue), rule, p: Number(a.priority) || 0 });
  }
  return out.sort((a, b) => a.p - b.p).map(({ p: _p, ...x }) => x);
}
