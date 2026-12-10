/**
 * 光标在表格里时工具栏上多出来的三样（2026-12-10，原来是「加行 / 加列 / 删行 / 删列 / 删除表格」五个字的按钮）：
 * - 「表格」菜单：上下插入行、左右插入列、合并 / 拆分单元格、标题行 / 标题列、删除行 / 列 / 表格；
 * - 单元格底色；
 * - 垂直对齐（靠上 / 居中 / 靠下）。
 * 拖过几个格子（选中的格子有浅色底）以后，底色、对齐、加粗、文字颜色这些都是对选中的格子一起生效；合并要先拖选两个以上的格子。
 * 左右对齐还是工具栏上原来的「对齐」。
 */
import { useEditorState, type Editor } from '@tiptap/react';
import { Icon, cx } from '../shell/ui';
import { Drop } from './format';
import { T } from './i18n';
import { VALIGNS, cellBgOf, valignOf, type VAlign } from './tablecell';
import { BG_COLORS } from './textstyle';

/** 格子的底色：文字底纹那几种，再加几种更浅的（大片的格子用浅一点的好看） */
const CELL_COLORS: [string, string][] = [
  ['#F2F3F5', T.cGray], ['#FDE2E2', T.cRed], ['#FEEAD2', T.cOrange], ['#FAF1D1', T.cYellow], ['#D9F5D6', T.cGreen], ['#E1EAFF', T.cBlue], ['#ECE2FE', T.cPurple],
  ...BG_COLORS.map(([v], i): [string, string] => [v, [T.cGray, T.cRed, T.cOrange, T.cYellow, T.cGreen, T.cBlue, T.cPurple][i] + ' +']),
];
/** 光标所在（或选中的第一个）格子的属性 */
const cellAttr = (e: Editor, k: string): unknown => e.getAttributes('tableCell')[k] ?? e.getAttributes('tableHeader')[k];

export function TableMenu({ editor }: { editor: Editor }) {
  const can = useEditorState({ editor, selector: ({ editor: e }) => ({ merge: e.can().mergeCells(), split: e.can().splitCell() }) });
  const c = () => editor.chain().focus();
  const item = (icon: string, label: string, run: () => void, close: () => void, opt?: { off?: boolean; crit?: boolean }) => (
    <button key={label} type="button" role="menuitem" className={cx('fmt-i', opt?.crit && 'crit')} disabled={opt?.off} onClick={() => { run(); close(); }}><Icon name={icon} />{label}</button>
  );
  return (
    <Drop title={T.tbl} label={<><Icon name="grid" /><span className="lbl">{T.tbl}</span></>}>
      {(close) => <>
        {item('up', T.rowAbove, () => c().addRowBefore().run(), close)}
        {item('arrowdown', T.rowBelow, () => c().addRowAfter().run(), close)}
        {item('arrowleft', T.colLeft, () => c().addColumnBefore().run(), close)}
        {item('arrow', T.colRight, () => c().addColumnAfter().run(), close)}
        <div className="fmt-d" />
        {item('merge', T.merge, () => c().mergeCells().run(), close, { off: !can.merge })}
        {item('split', T.split, () => c().splitCell().run(), close, { off: !can.split })}
        {can.merge || can.split ? null : <p className="fmt-hint">{T.mergeHint}</p>}
        <div className="fmt-d" />
        {item('h1', T.headRow, () => c().toggleHeaderRow().run(), close)}
        {item('h1', T.headCol, () => c().toggleHeaderColumn().run(), close)}
        <div className="fmt-d" />
        {item('x', T.delRow, () => c().deleteRow().run(), close)}
        {item('x', T.delCol, () => c().deleteColumn().run(), close)}
        {item('trash', T.delTable, () => c().deleteTable().run(), close, { crit: true })}
      </>}
    </Drop>
  );
}

export function CellBgPick({ editor }: { editor: Editor }) {
  const cur = useEditorState({ editor, selector: ({ editor: e }) => cellBgOf(cellAttr(e, 'background')) ?? '' });
  const set = (v: string | null) => editor.chain().focus().setCellAttribute('background', v).run();
  return (
    <Drop title={T.cellBg} label={<span className="fmt-hl" aria-hidden="true"><Icon name="fill" /><i style={cur ? { background: cur } : undefined} /></span>}>
      {(close) => <>
        <button type="button" role="menuitem" className="fmt-i" onClick={() => { set(null); close(); }}><span className="sw-none" />{T.noBg}</button>
        <div className="fmt-sw">
          {CELL_COLORS.map(([v, name]) => (
            <button key={v} type="button" role="menuitemradio" aria-checked={cur === v} className={cx('sw', cur === v && 'on')} style={{ background: v }} title={name} aria-label={`${T.cellBg}: ${name}`} onClick={() => { set(v); close(); }} />
          ))}
        </div>
      </>}
    </Drop>
  );
}

const V_TEXT: Record<VAlign, string> = { top: T.vTop, middle: T.vMid, bottom: T.vBot };

export function CellVAlignPick({ editor }: { editor: Editor }) {
  const cur: VAlign = useEditorState({ editor, selector: ({ editor: e }) => valignOf(cellAttr(e, 'valign')) ?? 'top' });
  const set = (v: VAlign) => editor.chain().focus().setCellAttribute('valign', v === 'top' ? null : v).run();
  return (
    <Drop title={`${T.valign}: ${V_TEXT[cur]}`} label={<Icon name={`valign${cur}`} />}>
      {(close) => VALIGNS.map((v) => (
        <button key={v} type="button" role="menuitemradio" aria-checked={cur === v} className={cx('fmt-i', cur === v && 'on')} onClick={() => { set(v); close(); }}><Icon name={`valign${v}`} />{V_TEXT[v]}</button>
      ))}
    </Drop>
  );
}
