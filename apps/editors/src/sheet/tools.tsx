/**
 * Lark 有、Univer 开源版没有现成按钮的几个工具（用户 2026-12-15：「请参考 lark 补充完善」，照着 Lark 的菜单一项项对过）：
 * 删除重复项、高亮重复值、分列、清理空格、文本转数字（「数据」页签和右键菜单）、转置粘贴（右键的选择性粘贴）、高亮所在行列（「视图」）、备注（「插入」）。
 * 改格子都走 Univer 的命令：撤销一次退回，保护范围、只读的限制照样管。
 */
import { useMemo, useState } from 'react';
import { ICommandService, IUndoRedoService, IUniverInstanceService, UniverInstanceType, type FUniver, type ICellData, type IDisposable, type IRange, type Univer, type Workbook } from '@univerjs/presets';
import { DeleteRangeMoveUpCommand, ISheetClipboardService, IconManager, PASTE_SPECIAL_MENU_ID, SheetsSelectionsService, SplitDelimiterEnum, SplitTextToColumnsCommand, TextToNumberCommand, expandToContinuousRange } from '@univerjs/preset-sheets-core';
import { Modal, cx, toast } from '../shell/ui';
import { DELIMITERS, duplicateRows, guessDelimiter, looksLikeHeader, runsFromBottom, tidySpaces } from './clean';
import { T } from './i18n';

/** 一次最多处理这么多格子：选了整列整张表时先按有内容的部分裁，裁完还这么多就请人选小一点 */
const MAX_CELLS = 500_000;
/** 高亮重复值用的颜色（浅红底），清除时也按它认：人自己在条件格式里设的重复值规则不动 */
const DUP_BG = '#ffd6d6';
const CROSS_KEY = 'cai.sheet.cross';

/** 菜单图标：16×16 描边，和编辑器其余地方一样 */
const PATHS: Record<string, string> = {
  CaiDedupeIcon: '<rect x="2.5" y="2.5" width="7" height="7" rx="1"/><path d="M12 6.5h.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V12M4.5 6h3"/>',
  CaiDupMarkIcon: '<path d="M2.5 13.5h11M4 10.5l6-6 2.5 2.5-6 6H4z"/>',
  CaiSplitIcon: '<path d="M8 2.5v11M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3"/>',
  CaiTidyIcon: '<path d="M2.5 9.5v3h11v-3M5 4.5h6M8 4.5v5"/>',
  CaiNumberIcon: '<path d="M6 2.5 4.5 13.5M11.5 2.5 10 13.5M2.5 6h11M2.5 10.5h11"/>',
  CaiCrossIcon: '<path d="M2.5 6.5h11v3h-11zM6.5 2.5h3v11h-3z"/>',
  CaiNoteIcon: '<path d="M3.5 2.5h9a1 1 0 0 1 1 1v6l-4 4h-6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM13.5 9.5h-3a1 1 0 0 0-1 1v3M5 5.5h6M5 8h3.5"/>',
};
function iconOf(d: string) {
  return function ToolIcon(p: { className?: string; style?: React.CSSProperties }) {
    return <svg className={p.className} style={p.style} width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: d }} />;
  };
}

export type ToolDialog =
  | { kind: 'dedupe'; range: IRange; rows: string[][]; label: string; firstCol: number }
  | { kind: 'split'; range: IRange; cells: string[]; label: string };

const colName = (c: number): string => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

export class SheetTools {
  private cross: IDisposable[] = [];
  private crossOn = localStorage.getItem(CROSS_KEY) === '1';
  private sub: { unsubscribe(): void } | null = null;

  constructor(private readonly univer: Univer, private readonly api: FUniver, private readonly readonly: () => boolean, private readonly open: (d: ToolDialog | null) => void) {}

  /** 菜单只能在建好工作簿以后加（服务那时才注册），一个实例一次 */
  install() {
    if (this.sub) return;
    // 直接听选区服务：facade 的 SelectionChanged 事件在工作簿建好以后再挂，点格子、按方向键都收不到
    this.sub = this.univer.__getInjector().get(SheetsSelectionsService).selectionChanged$.subscribe(() => { if (this.crossOn) this.drawCross(); });
    try {
      const icons = this.univer.__getInjector().get(IconManager);
      for (const [k, d] of Object.entries(PATHS)) icons.register(k, iconOf(d));
      const item = (id: string, title: string, icon: string, run: () => void, at?: [number, number, number?]) => this.api.createMenu({
        id, title, tooltip: title, icon, action: () => this.guard(run), ...(at ? { gridLayout: { row: at[0], column: at[1], rowSpan: at[2] ?? 1, showLabel: true } } : {}),
      });
      const tools = (p: string, grid: boolean) => [
        item(p + 'dedupe', T.dedupe, 'CaiDedupeIcon', () => this.dedupe(), grid ? [1, 1] : undefined), item(p + 'split', T.split, 'CaiSplitIcon', () => this.split(), grid ? [2, 1] : undefined),
        item(p + 'dupMark', T.dupMark, 'CaiDupMarkIcon', () => this.markDuplicates(), grid ? [1, 2] : undefined), item(p + 'dupClear', T.dupClear, 'ClearFormatDoubleIcon', () => this.clearDuplicates(), grid ? [2, 2] : undefined),
        item(p + 'tidy', T.tidy, 'CaiTidyIcon', () => this.tidy(), grid ? [1, 3] : undefined), item(p + 'number', T.toNumber, 'CaiNumberIcon', () => this.toNumber(), grid ? [2, 3] : undefined),
      ];
      for (const m of tools('cai.tool.', true)) m.appendTo('ribbon.data.others');
      const [dedupe, split, mark, clear, tidy, number] = tools('cai.ctx.', false);
      this.api.createSubmenu({ id: 'cai.ctx.data', title: T.dataTools, icon: 'CaiDedupeIcon' }).addSubmenu(dedupe!).addSubmenu(mark!).addSubmenu(clear!).addSeparator().addSubmenu(split!).addSubmenu(tidy!).addSubmenu(number!).appendTo(['contextMenu.mainArea', 'contextMenu.data']);
      this.api.createMenu({ id: 'cai.transpose', title: T.transpose, order: 99, action: () => this.guard(() => this.pasteTransposed()) }).appendTo(['contextMenu.mainArea', 'contextMenu.format', PASTE_SPECIAL_MENU_ID]);
      item('cai.note', T.note, 'CaiNoteIcon', () => { void this.command('sheet.operation.add-note-popup'); }, [1, 6, 2]).appendTo('ribbon.insert.cell');
      this.api.createMenu({ id: 'cai.cross', title: T.cross, tooltip: T.cross, icon: 'CaiCrossIcon', action: () => this.toggleCross(), gridLayout: { row: 2, column: 2, showLabel: true } }).appendTo('ribbon.view.Visibility');
    } catch (e) { console.error(e); /* 菜单加不上不影响编辑 */ }
    this.drawCross();
  }

  dispose() { this.sub?.unsubscribe(); this.clearCross(); }

  private guard(run: () => void) { if (this.readonly()) toast(T.readonly); else run(); }
  private command(id: string, params?: object) { return this.univer.__getInjector().get(ICommandService).executeCommand(id, params); }

  /** 现在选中的一片，裁到有内容的地方；expand：只选了一格时扩到连着有内容的一整片（和 Excel、Lark 一样） */
  private picked(expand: boolean): { range: IRange; unitId: string; subUnitId: string } | null {
    const wb = this.api.getActiveWorkbook(), sh = wb?.getActiveSheet(), r = sh?.getSelection()?.getActiveRange()?.getRange();
    if (!wb || !sh || !r) return null;
    const model = this.univer.__getInjector().get(IUniverInstanceService).getUnit<Workbook>(wb.getId(), UniverInstanceType.UNIVER_SHEET)?.getSheetBySheetId(sh.getSheetId());
    if (!model) return null;
    let range: IRange = { startRow: r.startRow, endRow: r.endRow, startColumn: r.startColumn, endColumn: r.endColumn };
    if (expand && r.startRow === r.endRow && r.startColumn === r.endColumn) {
      const e = expandToContinuousRange(range, { up: true, down: true, left: true, right: true }, model);
      range = { startRow: e.startRow, endRow: e.endRow, startColumn: e.startColumn, endColumn: e.endColumn };
      // 数据上面常有一行合并成一格的大标题，扩选会带进来：选中的格子上面的合并行不要
      for (const m of this.merges()) if (m.endRow < r.startRow && m.endRow >= range.startRow && m.startColumn <= range.endColumn && m.endColumn >= range.startColumn) range.startRow = m.endRow + 1;
    }
    // 选整行、整列时行列号可能是 NaN
    const n = (x: number, d: number) => (Number.isFinite(x) ? x : d);
    range = { startRow: n(range.startRow, 0), startColumn: n(range.startColumn, 0), endRow: Math.min(n(range.endRow, Infinity), Math.max(model.getLastRowWithContent(), 0)), endColumn: Math.min(n(range.endColumn, Infinity), Math.max(model.getLastColumnWithContent(), 0)) };
    if (range.endRow < range.startRow || range.endColumn < range.startColumn) { toast(T.emptyRange); return null; }
    if ((range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1) > MAX_CELLS) { toast(T.tooBig); return null; }
    return { range, unitId: wb.getId(), subUnitId: sh.getSheetId() };
  }
  private fRange(r: IRange) { return this.api.getActiveWorkbook()!.getActiveSheet().getRange(r.startRow, r.startColumn, r.endRow - r.startRow + 1, r.endColumn - r.startColumn + 1); }
  private merges() { return this.api.getActiveWorkbook()!.getActiveSheet().getMergeData().map((m) => m.getRange()); }
  private hasMerge(r: IRange) {
    return this.merges().some((m) => m.startRow <= r.endRow && m.endRow >= r.startRow && m.startColumn <= r.endColumn && m.endColumn >= r.startColumn);
  }

  /* ---------- 删除重复项 ---------- */
  private dedupe() {
    const p = this.picked(true);
    if (!p) return;
    if (this.hasMerge(p.range)) { toast(T.hasMerged); return; }
    const f = this.fRange(p.range), rows = f.getDisplayValues();
    if (!rows.some((r) => r.some((x) => String(x ?? '').trim()))) { toast(T.emptyRange); return; }
    f.activate();
    this.open({ kind: 'dedupe', range: p.range, rows, label: f.getA1Notation(), firstCol: p.range.startColumn });
  }
  async runDedupe(range: IRange, dups: number[]) {
    const wb = this.api.getActiveWorkbook(), sh = wb?.getActiveSheet();
    if (!wb || !sh || !dups.length) return;
    const injector = this.univer.__getInjector(), cmd = injector.get(ICommandService);
    // 这个命令是异步的，要一段等完再删下一段。一段一段删（公式引用、条件格式、下拉列表由 Univer 跟着挪），合成一次撤销
    const batch = injector.get(IUndoRedoService).beginUndoRedoGroup(wb.getId(), `cai-dedupe-${Date.now()}`, 'append');
    let done = 0;
    try {
      for (const [a, b] of runsFromBottom(dups)) {
        const ok = await cmd.executeCommand(DeleteRangeMoveUpCommand.id, { range: { ...range, startRow: range.startRow + a, endRow: range.startRow + b } });
        if (ok) done += b - a + 1;
      }
    } finally { batch.dispose(); }
    if (done) toast(T.dedupeDone(done));
  }

  /* ---------- 高亮重复值 ---------- */
  private dupRules() {
    const sh = this.api.getActiveWorkbook()!.getActiveSheet();
    return sh.getConditionalFormattingRules().filter((r) => { const x = r.rule as { subType?: string; style?: { bg?: { rgb?: string } } }; return x.subType === 'duplicateValues' && sameColor(x.style?.bg?.rgb, DUP_BG); });
  }
  private markDuplicates() {
    const p = this.picked(false);
    if (!p) return;
    const sh = this.api.getActiveWorkbook()!.getActiveSheet();
    sh.addConditionalFormattingRule(sh.newConditionalFormattingRule().setDuplicateValues().setBackground(DUP_BG).setRanges([p.range]).build());
  }
  private clearDuplicates() {
    const sh = this.api.getActiveWorkbook()!.getActiveSheet();
    for (const r of this.dupRules()) sh.deleteConditionalFormattingRule(r.cfId);
  }

  /* ---------- 分列 ---------- */
  private split() {
    const p = this.picked(false);
    if (!p) return;
    if (p.range.startColumn !== p.range.endColumn) { toast(T.oneColumn); return; }
    if (this.hasMerge(p.range)) { toast(T.hasMerged); return; }
    const f = this.fRange(p.range), cells = f.getDisplayValues().map((r) => String(r[0] ?? ''));
    if (!cells.some((x) => x.trim())) { toast(T.emptyRange); return; }
    this.open({ kind: 'split', range: p.range, cells, label: f.getA1Notation() });
  }
  runSplit(range: IRange, delimiter: number, custom: string, asOne: boolean) {
    const wb = this.api.getActiveWorkbook();
    if (!wb) return;
    void this.command(SplitTextToColumnsCommand.id, { unitId: wb.getId(), subUnitId: wb.getActiveSheet().getSheetId(), range, delimiter, customDelimiter: delimiter === SplitDelimiterEnum.Custom ? custom : undefined, treatMultipleDelimitersAsOne: asOne });
  }

  /* ---------- 清理空格、文本转数字 ---------- */
  private tidy() {
    const p = this.picked(true);
    if (!p) return;
    const f = this.fRange(p.range), grid = f.getCellDataGrid(), out: Record<number, Record<number, ICellData>> = {};
    let n = 0;
    grid.forEach((row, r) => row.forEach((cell, c) => {
      // 公式、富文本（带链接的）不动
      if (!cell || cell.f || cell.si || cell.p || typeof cell.v !== 'string') return;
      const v = tidySpaces(cell.v);
      if (v !== cell.v) { (out[p.range.startRow + r] ??= {})[p.range.startColumn + c] = { v, t: cell.t }; n++; }
    }));
    if (!n) { toast(T.tidyNone); return; }
    void this.command('sheet.command.set-range-values', { unitId: p.unitId, subUnitId: p.subUnitId, value: out }).then((ok) => { if (ok) toast(T.tidyDone(n)); });
  }
  private toNumber() {
    const p = this.picked(true);
    if (!p) return;
    const texts = () => this.fRange(p.range).getCellDataGrid().flat().filter((c) => c && typeof c.v === 'string' && c.v !== '').length;
    const before = texts();
    void this.command(TextToNumberCommand.id, { unitId: p.unitId, subUnitId: p.subUnitId, ranges: [p.range] }).then(() => { const n = before - texts(); toast(n > 0 ? T.numberDone(n) : T.numberNone); });
  }

  /* ---------- 转置粘贴 ---------- */
  /** 拿最近一次在表格里复制的那片，行列对调后贴到选中的格子：带样式，公式贴算好的值（引用对调以后多半指错地方） */
  private pasteTransposed() {
    const cache = this.univer.__getInjector().get(ISheetClipboardService).copyContentCache(), id = cache.getLastCopyId(), src = id ? cache.get(id) : undefined;
    const wb = this.api.getActiveWorkbook(), sh = wb?.getActiveSheet(), at = sh?.getSelection()?.getActiveRange()?.getRange();
    const from = src ? this.univer.__getInjector().get(IUniverInstanceService).getUnit<Workbook>(src.unitId, UniverInstanceType.UNIVER_SHEET)?.getSheetBySheetId(src.subUnitId) : null;
    if (!wb || !sh || !at || !src?.range || !from) { toast(T.transposePick); return; }
    const { rows, cols } = src.range, out: Record<number, Record<number, ICellData>> = {};
    const needR = at.startRow + cols.length - sh.getMaxRows(), needC = at.startColumn + rows.length - sh.getMaxColumns();
    const batch = this.univer.__getInjector().get(IUndoRedoService).beginUndoRedoGroup(wb.getId(), `cai-transpose-${Date.now()}`, 'append');
    try {
      if (needR > 0) sh.insertRowsAfter(sh.getMaxRows() - 1, needR);
      if (needC > 0) sh.insertColumnsAfter(sh.getMaxColumns() - 1, needC);
      rows.forEach((r, i) => cols.forEach((c, j) => {
        const cell = from.getCellRaw(r, c), s = from.getComposedCellStyleByCellData(r, c, cell);
        (out[at.startRow + j] ??= {})[at.startColumn + i] = { v: cell?.v ?? null, t: cell?.t ?? null, f: null, si: null, p: cell?.p ?? null, s: s && Object.keys(s).length ? s : null };
      }));
      this.univer.__getInjector().get(ICommandService).syncExecuteCommand('sheet.command.set-range-values', { unitId: wb.getId(), subUnitId: sh.getSheetId(), value: out });
      sh.getRange(at.startRow, at.startColumn, cols.length, rows.length).activate();
    } finally { batch.dispose(); }
  }

  /* ---------- 高亮所在行列 ---------- */
  private toggleCross() { this.crossOn = !this.crossOn; localStorage.setItem(CROSS_KEY, this.crossOn ? '1' : '0'); this.drawCross(); }
  private clearCross() { for (const d of this.cross) { try { d.dispose(); } catch { /* 已经没了 */ } } this.cross = []; }
  private drawCross() {
    this.clearCross();
    if (!this.crossOn) return;
    try {
      const sh = this.api.getActiveWorkbook()?.getActiveSheet(), r = sh?.getSelection()?.getActiveRange()?.getRange();
      if (!sh || !r) return;
      const style = { stroke: 'transparent', strokeWidth: 0, fill: 'rgba(59, 108, 244, 0.09)', widgets: {}, hasAutoFill: false };
      this.cross = [sh.getRange(r.startRow, 0, 1, sh.getMaxColumns()).highlight(style, null), sh.getRange(0, r.startColumn, sh.getMaxRows(), 1).highlight(style, null)];
    } catch { /* 画不出来就不画 */ }
  }
}

/** 颜色写法可能被 Univer 换成 rgb(…)：比数字 */
function sameColor(a: string | undefined, hex: string): boolean {
  if (!a) return false;
  const nums = (x: string) => x[0] === '#' ? [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)) : (x.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  return nums(a).join() === nums(hex).join();
}

/* ---------- 弹窗 ---------- */

export function ToolDialogs({ dialog, tools, onClose }: { dialog: ToolDialog | null; tools: SheetTools; onClose: () => void }) {
  if (!dialog) return null;
  return dialog.kind === 'dedupe' ? <DedupeDialog d={dialog} tools={tools} onClose={onClose} /> : <SplitDialog d={dialog} tools={tools} onClose={onClose} />;
}

function Foot({ onClose, onOk, disabled }: { onClose: () => void; onOk: () => void; disabled?: boolean }) {
  return <><button type="button" className="btn" onClick={onClose}>{T.cancel}</button><button type="button" className="btn primary" disabled={disabled} onClick={() => { onOk(); onClose(); }}>{T.apply}</button></>;
}

function DedupeDialog({ d, tools, onClose }: { d: Extract<ToolDialog, { kind: 'dedupe' }>; tools: SheetTools; onClose: () => void }) {
  const width = d.rows[0]?.length ?? 0, all = useMemo(() => Array.from({ length: width }, (_, i) => i), [width]);
  const [header, setHeader] = useState(() => looksLikeHeader(d.rows)), [cols, setCols] = useState<number[]>(all);
  const dups = useMemo(() => (cols.length ? duplicateRows(d.rows, cols, header) : []), [d.rows, cols, header]);
  const name = (i: number) => { const h = header ? d.rows[0]?.[i]?.trim() : ''; return colName(d.firstCol + i) + (h ? ` · ${h}` : ''); };
  return (
    <Modal title={T.dedupe} onClose={onClose} footer={<Foot onClose={onClose} disabled={!dups.length} onOk={() => { void tools.runDedupe(d.range, dups); }} />}>
      <p className="sh-tool-hint">{T.range(d.label)}<br />{T.dedupeHint}</p>
      <label className="sh-check"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />{T.hasHeader}</label>
      <div className="sh-tool-l">{T.columns}</div>
      <div className="sh-tool-cols">
        <label className="sh-check"><input type="checkbox" checked={cols.length === width} onChange={(e) => setCols(e.target.checked ? all : [])} /><b>{T.allColumns}</b></label>
        {all.map((i) => <label key={i} className="sh-check"><input type="checkbox" checked={cols.includes(i)} onChange={(e) => setCols(e.target.checked ? [...cols, i].sort((a, b) => a - b) : cols.filter((x) => x !== i))} /><span>{name(i)}</span></label>)}
      </div>
      <p className={cx('sh-tool-n', dups.length > 0 && 'on')} role="status">{dups.length ? T.dedupeFound(dups.length) : T.noDup}</p>
    </Modal>
  );
}

function SplitDialog({ d, tools, onClose }: { d: Extract<ToolDialog, { kind: 'split' }>; tools: SheetTools; onClose: () => void }) {
  const [sep, setSep] = useState(() => guessDelimiter(d.cells)), [custom, setCustom] = useState(''), [asOne, setAsOne] = useState(true);
  const ch = sep === SplitDelimiterEnum.Custom ? custom : DELIMITERS.find(([id]) => id === sep)?.[1] ?? '';
  const cut = (x: string) => { if (!ch) return [x]; const a = x.split(ch); return asOne ? a.filter((y, i) => y !== '' || i === 0) : a; };
  const rows = d.cells.filter((x) => x.trim()).slice(0, 5).map(cut), w = Math.max(1, ...rows.map((r) => r.length));
  const opts: [number, string][] = [[SplitDelimiterEnum.Comma, T.comma], [SplitDelimiterEnum.Semicolon, T.semicolon], [SplitDelimiterEnum.Space, T.space], [SplitDelimiterEnum.Tab, T.tab], [SplitDelimiterEnum.Custom, T.custom]];
  return (
    <Modal title={T.split} onClose={onClose} footer={<Foot onClose={onClose} disabled={!ch || w < 2} onOk={() => tools.runSplit(d.range, sep, custom, asOne)} />}>
      <p className="sh-tool-hint">{T.range(d.label)}<br />{T.splitHint}</p>
      <div className="sh-tool-l">{T.delimiter}</div>
      <div className="sh-tool-seps" role="radiogroup" aria-label={T.delimiter}>{opts.map(([id, l]) => <button key={id} type="button" role="radio" aria-checked={sep === id} className={cx('btn sm', sep === id && 'primary')} onClick={() => setSep(id)}>{l}</button>)}</div>
      {sep === SplitDelimiterEnum.Custom ? <input className="input" autoFocus value={custom} maxLength={10} placeholder={T.customPh} aria-label={T.customPh} onChange={(e) => setCustom(e.target.value)} /> : null}
      <label className="sh-check"><input type="checkbox" checked={asOne} onChange={(e) => setAsOne(e.target.checked)} />{T.mergeDelims}</label>
      <div className="sh-tool-l">{T.preview}</div>
      <div className="sh-tool-prev"><table><tbody>{rows.map((r, i) => <tr key={i}>{Array.from({ length: w }, (_, c) => <td key={c}>{r[c] ?? ''}</td>)}</tr>)}</tbody></table></div>
    </Modal>
  );
}
