/**
 * 光标在表格里时工具栏上多出来的三样（2026-12-10，原来是「加行 / 加列 / 删行 / 删列 / 删除表格」五个字的按钮）：
 * - 「表格」菜单：上下插入行、左右插入列、上下左右挪、合并 / 拆分单元格、标题行 / 标题列、删除行 / 列 / 表格（2026-12-16 起这些在表格边上的把手里也有，见 tablehandles.tsx）；
 * - 单元格底色；
 * - 垂直对齐（靠上 / 居中 / 靠下）。
 * 拖过几个格子（选中的格子有浅色底）以后，底色、对齐、加粗、文字颜色这些都是对选中的格子一起生效；合并要先拖选两个以上的格子。
 * 左右对齐还是工具栏上原来的「对齐」。
 */
import { useEditorState, type Editor } from '@tiptap/react';
import { Icon, cx } from '../shell/ui';
import { Drop } from './format';
import { T } from './i18n';
import { Item, insertBy, removeBy, stepBy } from './tablehandles';
import { tableOfSelection } from './tableops';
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
  const can = useEditorState({ editor, selector: ({ editor: e }) => {
    const t = tableOfSelection(e.state);
    return { merge: e.can().mergeCells(), split: e.can().splitCell(), rows: t ? t.rows[1] - t.rows[0] : 1, cols: t ? t.cols[1] - t.cols[0] : 1,
      up: !!stepBy(e, 'row', -1), down: !!stepBy(e, 'row', 1), left: !!stepBy(e, 'col', -1), right: !!stepBy(e, 'col', 1) };
  } });
  const c = () => editor.chain().focus();
  return (
    <Drop title={T.tbl} label={<><Icon name="grid" /><span className="lbl">{T.tbl}</span></>}>
      {(close) => {
        const go = (fn: () => void) => () => { fn(); close(); };
        return <>
          <Item icon="up" label={T.rowAbove} onPick={go(() => insertBy(editor, 'row', false))} />
          <Item icon="arrowdown" label={T.rowBelow} onPick={go(() => insertBy(editor, 'row', true))} />
          <Item icon="arrowleft" label={T.colLeft} onPick={go(() => insertBy(editor, 'col', false))} />
          <Item icon="arrow" label={T.colRight} onPick={go(() => insertBy(editor, 'col', true))} />
          <div className="fmt-d" />
          {/* 挪位置也能拖表格边上的把手（tablehandles.tsx），这里给触屏和只用键盘的人；四个放一行，菜单不至于太长 */}
          <div className="fmt-mv" role="group">
            {([['moveup', T.rowMove(T.rowUp), can.up, 'row', -1], ['movedown', T.rowMove(T.rowDown), can.down, 'row', 1], ['moveleft', T.colMove(T.colToLeft), can.left, 'col', -1], ['moveright', T.colMove(T.colToRight), can.right, 'col', 1]] as const).map(([icon, label, ok, axis, dir]) => (
              <button key={icon} type="button" role="menuitem" className="fmt-i" title={label} aria-label={label} disabled={!ok} onClick={() => stepBy(editor, axis, dir)?.()}><Icon name={icon} /></button>
            ))}
          </div>
          <div className="fmt-d" />
          <Item icon="merge" label={T.merge} off={!can.merge} onPick={go(() => c().mergeCells().run())} />
          <Item icon="split" label={T.split} off={!can.split} onPick={go(() => c().splitCell().run())} />
          {can.merge || can.split ? null : <p className="fmt-hint">{T.mergeHint}</p>}
          <div className="fmt-d" />
          <Item icon="h1" label={T.headRow} onPick={go(() => c().toggleHeaderRow().run())} />
          <Item icon="h1" label={T.headCol} onPick={go(() => c().toggleHeaderColumn().run())} />
          <div className="fmt-d" />
          <Item icon="x" label={T.delRows(can.rows)} onPick={go(() => removeBy(editor, 'row'))} />
          <Item icon="x" label={T.delCols(can.cols)} onPick={go(() => removeBy(editor, 'col'))} />
          <Item icon="trash" crit label={T.delTable} onPick={go(() => c().deleteTable().run())} />
        </>;
      }}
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
