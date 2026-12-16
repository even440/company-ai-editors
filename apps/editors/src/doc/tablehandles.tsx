/**
 * 表格边上的把手（用户 2026-12-16：「在线文档中的表格支持插入行、列；删除行、列，还有支持拖动位置」）。
 * 插入、删除原来只在工具栏的「表格」菜单里，光标在表格里才出来，用户没找到；挪位置原来没有。照 Lark：鼠标移到表格上（或光标在表格里）时
 * - 表格上边、左边各出一条窄条，一列、一行一格：点一下选中这一列 / 行、弹出菜单（插入、上下左右移、清空、删除），按住拖动换位置，蓝线是松手以后落的地方；
 *   按住 Shift 点另一格选中连着的几行 / 列，拖其中一格是一起挪；
 * - 窄条上两格交界的地方停一下出「+」，点一下就在那儿插一行 / 列；
 * - 左上角的小方块选中整张表，菜单里能删表格。
 * 表格长、上边滚出去了的时候，列的窄条贴在正文区域的顶上（position: sticky），不用滚回去。
 * 格子里的右键留给浏览器 / 桌面版自己的剪切、复制、粘贴（网页在桌面版里读不了剪贴板，自己画菜单就没有「粘贴」了）。
 * 和图片的手柄一样放在正文的滚动容器里绝对定位，不用节点视图、不往正文里写东西；文档怎么变在 tableops.ts。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, type RefObject } from 'react';
import type { Transaction } from '@tiptap/pm/state';
import { CellSelection, deleteCellSelection } from '@tiptap/pm/tables';
import type { Editor } from '@tiptap/react';
import { Icon, cx } from '../shell/ui';
import { T } from './i18n';
import { blockOf, dropsOf, insertAt, moveRange, removeRange, selectRange, sizeOf, stepOf, tableAt, tableOfSelection, type Axis, type TableAt } from './tableops';

/** 量出来的位置，都是相对滚动容器内容的：行、列的分界线，表格看得见的那一段（宽的表在 .tableWrapper 里左右滚） */
interface Geo { rows: number[]; cols: number[]; left: number; right: number; selRows: [number, number] | null; selCols: [number, number] | null }
interface Menu { kind: Axis | 'table'; a: number; b: number; x: number; y: number }
interface Drag { axis: Axis; a: number; b: number; at: number | null }

/** 按住以后移动这么多像素才算拖 */
const DRAG_FROM = 4;
/** 拖到离边多近时自动滚 */
const EDGE = 44;

/** 页面上的表格（.tableWrapper）→ 文档里的表 */
function tableOf(editor: Editor, wrap: HTMLElement | null): TableAt | null {
  const body = wrap?.isConnected ? wrap.querySelector(':scope > table > tbody') : null;
  if (!body || editor.isDestroyed) return null;
  try { return tableAt(editor.state.doc, editor.view.posAtDOM(body, 0) - 1); } catch { return null; }
}
/** 光标所在的表格在页面上的元素 */
function wrapOfSelection(editor: Editor): HTMLElement | null {
  const t = editor.isDestroyed ? null : tableOfSelection(editor.state), dom = t ? editor.view.nodeDOM(t.pos) : null;
  return dom instanceof HTMLElement && dom.classList.contains('tableWrapper') ? dom : null;
}

function measure(editor: Editor, wrap: HTMLElement | null, el: HTMLElement): Geo | null {
  const t = tableOf(editor, wrap), table = wrap?.querySelector<HTMLTableElement>(':scope > table');
  if (!t || !table) return null;
  const br = el.getBoundingClientRect(), dx = el.scrollLeft - br.left, dy = el.scrollTop - br.top, r1 = (n: number) => Math.round(n * 10) / 10;
  const trs = Array.from(table.tBodies[0]?.rows ?? []);
  // 正文正在重画、页面和文档对不上的一瞬间：这次不量，下一帧再来
  if (trs.length !== t.map.height) return null;
  const rows = trs.map((r) => r1(r.getBoundingClientRect().top + dy));
  rows.push(r1(trs[trs.length - 1].getBoundingClientRect().bottom + dy));
  const cols = new Array<number>(t.map.width + 1).fill(NaN);
  let left = t.map.width + 1, off = 0;
  for (let i = 0; i < trs.length && left > 0; i++) {
    let p = off + 1;
    const row = t.table.child(i);
    for (let j = 0; j < row.childCount && j < trs[i].cells.length; j++) {
      const c = t.map.colCount(p), n = Number(row.child(j).attrs.colspan) || 1, r = trs[i].cells[j].getBoundingClientRect();
      if (Number.isNaN(cols[c])) { cols[c] = r1(r.left + dx); left--; }
      if (Number.isNaN(cols[c + n])) { cols[c + n] = r1(r.right + dx); left--; }
      p += row.child(j).nodeSize;
    }
    off += row.nodeSize;
  }
  // 每一行都合并着、量不出来的线：取前一条（那一列看不见，窄条也就没有）
  for (let i = 0; i < cols.length; i++) if (Number.isNaN(cols[i])) cols[i] = cols[i - 1] ?? 0;
  const w = wrap!.getBoundingClientRect(), sel = editor.state.selection, s = sel instanceof CellSelection ? tableOfSelection(editor.state) : null;
  const mine = s?.pos === t.pos ? s : null;
  return {
    rows, cols, left: r1(w.left + dx), right: r1(Math.min(w.right, table.getBoundingClientRect().right) + dx),
    selRows: mine && mine.cols[0] === 0 && mine.cols[1] === t.map.width ? mine.rows : null,
    selCols: mine && mine.rows[0] === 0 && mine.rows[1] === t.map.height ? mine.cols : null,
  };
}

/** 弹出的菜单：贴着点的地方，放不下就往回收；点外面、按 Esc、滚动时收起 */
function Pop({ x, y, label, onClose, children }: { x: number; y: number; label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } onClose(); };
    const scroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('pointerdown', down, true); document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', scroll, true); window.addEventListener('blur', onClose); window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', scroll, true); window.removeEventListener('blur', onClose); window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return <div ref={ref} className="fmt-pane tbh-menu" role="menu" aria-label={label} style={at} onMouseDown={(e) => e.preventDefault()}>{children}</div>;
}

export function TableHandles({ editor, box, zoom }: { editor: Editor; box: RefObject<HTMLDivElement | null>; zoom: number }) {
  const [wrap, setWrap] = useState<HTMLElement | null>(null), [geo, setGeo] = useState<Geo | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null), [drag, setDrag] = useState<Drag | null>(null);
  const wrapRef = useRef(wrap), geoRef = useRef(geo), busy = useRef(false);
  wrapRef.current = wrap; geoRef.current = geo; busy.current = !!menu || !!drag;
  /** 正在拖时怎么收场（组件没了、按了 Esc） */
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  const look = useCallback(() => {
    const el = box.current;
    const next = el && !editor.isDestroyed ? measure(editor, wrapRef.current, el) : null;
    // 打字时每个键都来量一次，位置没变就不重画
    if (JSON.stringify(next) !== JSON.stringify(geoRef.current)) { geoRef.current = next; setGeo(next); }
  }, [editor, box]);

  // 鼠标在哪张表上；不在表上时看光标在不在表里。从表格挪到边上的把手，中间会经过空隙，四周留一点
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const pick = (w: HTMLElement | null) => { if (w !== wrapRef.current) { wrapRef.current = w; setWrap(w); } };
    const over = (e: PointerEvent) => {
      if (busy.current || e.pointerType === 'touch' || e.buttons) return;
      const t = e.target as Element | null;
      if (t?.closest('.tbh')) return;
      const hit = t?.closest<HTMLElement>('.tableWrapper');
      if (hit && editor.view.dom.contains(hit)) { pick(hit); return; }
      const cur = wrapRef.current?.getBoundingClientRect();
      if (cur && wrapRef.current!.isConnected && e.clientX > cur.left - 30 && e.clientX < cur.right + 10 && e.clientY > cur.top - 30 && e.clientY < cur.bottom + 10) return;
      pick(wrapOfSelection(editor));
    };
    const out = () => { if (!busy.current) pick(wrapOfSelection(editor)); };
    let raf = 0;
    const changed = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (editor.isDestroyed) return;
        const w = wrapOfSelection(editor);
        // 表格没了（删了、协同里被重画）或者还没有：换成光标所在的那张
        if (!wrapRef.current?.isConnected || (w && !wrapRef.current.matches(':hover'))) pick(w);
        look();
      });
    };
    el.addEventListener('pointermove', over); el.addEventListener('pointerleave', out);
    editor.on('transaction', changed);
    changed();
    return () => { el.removeEventListener('pointermove', over); el.removeEventListener('pointerleave', out); editor.off('transaction', changed); cancelAnimationFrame(raf); };
  }, [editor, box, look]);

  // 重新量：换了一张表、表格或正文的大小变了（上面的图加载出来、调列宽）、表格左右滚、页面缩放
  useLayoutEffect(() => {
    look();
    if (!wrap) return;
    const ro = new ResizeObserver(look), table = wrap.querySelector('table');
    ro.observe(editor.view.dom); if (table) ro.observe(table); if (box.current) ro.observe(box.current);
    wrap.addEventListener('scroll', look);
    return () => { ro.disconnect(); wrap.removeEventListener('scroll', look); };
  }, [editor, box, wrap, zoom, look]);

  const closeMenu = useCallback(() => setMenu(null), []);
  /** 在现在的表上改一下，改完光标回到正文 */
  const act = (fn: (tr: Transaction, t: TableAt) => void, scroll = true) => {
    const t = tableOf(editor, wrapRef.current);
    if (!t) return;
    editor.chain().focus(undefined, { scrollIntoView: false }).command(({ tr }) => { fn(tr, t); if (scroll) tr.scrollIntoView(); return true; }).run();
  };

  /** 按下一格：没拖就是点（选中、弹菜单），拖了就是挪位置 */
  const down = (e: RPointerEvent<HTMLElement>, axis: Axis, i: number) => {
    if (e.button !== 0 || cancel.current) return;
    e.preventDefault();
    const el = box.current, t = tableOf(editor, wrapRef.current), g = geoRef.current;
    if (!el || !t || !g) return;
    const n = sizeOf(t.map, axis), picked = axis === 'row' ? g.selRows : g.selCols;
    // 已经选中了连着的几行，按在其中一格上就是这几行一起；按住 Shift 是从选中的那几行接到这里
    const inside = !!picked && i >= picked[0] && i < picked[1] && picked[1] - picked[0] < n;
    const [a, b] = inside && !e.shiftKey ? blockOf(t.map, axis, picked[0], picked[1]) : e.shiftKey && picked ? blockOf(t.map, axis, Math.min(picked[0], i), Math.max(picked[1], i + 1)) : blockOf(t.map, axis, i, i + 1);
    const ok = dropsOf(t.map, axis), id = e.pointerId, x0 = e.clientX, y0 = e.clientY;
    let x = x0, y = y0, on = false, raf = 0, at: number | null = null;
    const aim = () => {
      const now = geoRef.current, r = el.getBoundingClientRect();
      if (!now) return;
      const line = axis === 'row' ? now.rows : now.cols, p = axis === 'row' ? y - r.top + el.scrollTop : x - r.left + el.scrollLeft;
      let best = -1;
      for (let k = 0; k < ok.length && k < line.length; k++) if (ok[k] && (best < 0 || Math.abs(line[k] - p) < Math.abs(line[best] - p))) best = k;
      const next = best < 0 || (best >= a && best <= b) ? null : best;
      if (next !== at) { at = next; setDrag({ axis, a, b, at }); }
    };
    /** 拖到边上自动滚：竖着滚正文，横着滚表格 */
    const roll = () => {
      raf = requestAnimationFrame(roll);
      const push = (p: number, lo: number, hi: number) => (p < lo + EDGE ? -Math.min(16, (lo + EDGE - p) / 3) : p > hi - EDGE ? Math.min(16, (p - hi + EDGE) / 3) : 0);
      if (axis === 'row') { const r = el.getBoundingClientRect(), d = push(y, r.top, r.bottom); if (d) { el.scrollTop += d; aim(); } }
      else { const w = wrapRef.current, r = w?.getBoundingClientRect(), d = r ? push(x, r.left, r.right) : 0; if (w && d) { const was = w.scrollLeft; w.scrollLeft += d; if (w.scrollLeft !== was) { look(); aim(); } } }
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      x = ev.clientX; y = ev.clientY;
      if (!on) {
        if (Math.hypot(x - x0, y - y0) < DRAG_FROM || b - a >= n) return;
        on = true; setMenu(null); setDrag({ axis, a, b, at: null });
        document.documentElement.classList.add('tbh-dragging');
        raf = requestAnimationFrame(roll);
      }
      aim();
    };
    const end = () => {
      cancel.current = null;
      cancelAnimationFrame(raf); setDrag(null);
      document.documentElement.classList.remove('tbh-dragging');
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop); window.removeEventListener('blur', end); document.removeEventListener('keydown', key, true);
    };
    const stop = (ev: PointerEvent) => { if (ev.pointerId === id) end(); };
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(); } };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const to = at, dragged = on;
      end();
      const now = tableOf(editor, wrapRef.current);
      // 拖的时候别人加了行、删了列：按下时数的是第几行已经不准了，不动
      if (!now || now.map.width !== t.map.width || now.map.height !== t.map.height) return;
      if (dragged) { if (to !== null) act((tr, m) => { moveRange(tr, m, axis, a, b, to); }, false); return; }
      act((tr, m) => selectRange(tr, m.pos, axis, a, b), false);
      setMenu({ kind: axis, a, b, x: ev.clientX + 6, y: ev.clientY + 10 });
    };
    cancel.current = end;
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop); window.addEventListener('blur', end); document.addEventListener('keydown', key, true);
  };
  /** 窄条上点右键和点一下一样 */
  const context = (e: { preventDefault: () => void; clientX: number; clientY: number }, axis: Axis, i: number) => {
    e.preventDefault();
    const t = tableOf(editor, wrapRef.current), picked = axis === 'row' ? geoRef.current?.selRows : geoRef.current?.selCols;
    if (!t) return;
    const [a, b] = picked && i >= picked[0] && i < picked[1] ? blockOf(t.map, axis, picked[0], picked[1]) : blockOf(t.map, axis, i, i + 1);
    act((tr, m) => selectRange(tr, m.pos, axis, a, b), false);
    setMenu({ kind: axis, a, b, x: e.clientX + 6, y: e.clientY + 10 });
  };
  const all = (e: RPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    act((tr, t) => selectRange(tr, t.pos, 'row', 0, t.map.height), false);
    setMenu({ kind: 'table', a: 0, b: 0, x: e.clientX + 6, y: e.clientY + 10 });
  };

  if (!geo) return null;
  const top = geo.rows[0], bottom = geo.rows[geo.rows.length - 1], has = (r: [number, number] | null, i: number) => !!r && i >= r[0] && i < r[1];
  const plus = (axis: Axis, i: number, style: { left: number } | { top: number }) => (
    <button key={`p${i}`} type="button" tabIndex={-1} className={`tbh-p ${axis}`} style={style} title={axis === 'row' ? T.rowHere : T.colHere} aria-label={axis === 'row' ? T.rowHere : T.colHere}
      onMouseDown={(e) => e.preventDefault()} onClick={() => act((tr, t) => { if (i <= sizeOf(t.map, axis)) insertAt(tr, t, axis, i); })}>
      <span className="tbh-b"><Icon name="plus" /></span>
      <i style={axis === 'row' ? { width: geo.right - geo.left } : { height: bottom - top }} />
    </button>
  );
  const d = drag;
  return (
    <>
      <div className={cx('tbh', d && 'on')} style={{ top, left: geo.left, width: geo.right - geo.left, height: bottom - top }}>
        {/* 行：表格左边 */}
        {geo.rows.slice(0, -1).map((y, i) => (geo.rows[i + 1] - y < 4 ? null : (
          <span key={`r${i}`} className={cx('tbh-s row', has(geo.selRows, i) && 'sel')} style={{ top: y - top, height: geo.rows[i + 1] - y }} title={T.gripRow}
            onPointerDown={(e) => down(e, 'row', i)} onContextMenu={(e) => context(e, 'row', i)} />
        )))}
        {geo.rows.map((y, i) => plus('row', i, { top: y - top }))}
        {/* 列：表格上边，滚出去了就贴在正文区域的顶上 */}
        <div className="tbh-top">
          <span className={cx('tbh-c', geo.selRows && geo.selCols && 'sel')} title={T.gripTable} onPointerDown={all} onContextMenu={(e) => e.preventDefault()} />
          {geo.cols.slice(0, -1).map((x, i) => {
            const l = Math.max(x, geo.left), r = Math.min(geo.cols[i + 1], geo.right);
            return r - l < 4 ? null : <span key={`c${i}`} className={cx('tbh-s col', has(geo.selCols, i) && 'sel')} style={{ left: l - geo.left, width: r - l }} title={T.gripCol}
              onPointerDown={(e) => down(e, 'col', i)} onContextMenu={(e) => context(e, 'col', i)} />;
          })}
          {geo.cols.map((x, i) => (x < geo.left - 1 || x > geo.right + 1 ? null : plus('col', i, { left: x - geo.left })))}
        </div>
        {d ? <>
          <span className="tbh-shade" style={d.axis === 'row' ? { left: 0, right: 0, top: geo.rows[d.a] - top, height: geo.rows[d.b] - geo.rows[d.a] }
            : { top: 0, bottom: 0, left: Math.max(0, geo.cols[d.a] - geo.left), width: Math.max(0, Math.min(geo.cols[d.b], geo.right) - Math.max(geo.cols[d.a], geo.left)) }} />
          {d.at === null ? null : <span className={`tbh-line ${d.axis}`} style={d.axis === 'row' ? { top: geo.rows[d.at] - top } : { left: Math.max(0, Math.min(geo.right, geo.cols[d.at]) - geo.left) }} />}
        </> : null}
      </div>
      {menu ? <Pop x={menu.x} y={menu.y} label={menu.kind === 'row' ? T.rowMenu : menu.kind === 'col' ? T.colMenu : T.tbl} onClose={closeMenu}>
        {menu.kind === 'table' ? <TableItems editor={editor} onDone={closeMenu} /> : <AxisItems editor={editor} axis={menu.kind} onDone={closeMenu} />}
      </Pop> : null}
    </>
  );
}

/* ---------- 菜单里的条目：把手的菜单和工具栏的「表格」菜单共用 ---------- */

/** 对选中的格子所在的那几行 / 列做一件事；光标只是放在格子里时就是那一行 / 列 */
function onSelection(editor: Editor, fn: (tr: Transaction, t: TableAt, r: { row: [number, number]; col: [number, number] }) => void) {
  editor.chain().focus().command(({ state, tr }) => {
    const t = tableOfSelection(state);
    if (!t) return false;
    fn(tr, t, { row: t.rows, col: t.cols });
    tr.scrollIntoView();
    return true;
  }).run();
}
/** 在选中的前面 / 后面插一行、一列 */
export const insertBy = (editor: Editor, axis: Axis, after: boolean) => onSelection(editor, (tr, t, r) => insertAt(tr, t, axis, r[axis][after ? 1 : 0]));
export const removeBy = (editor: Editor, axis: Axis) => onSelection(editor, (tr, t, r) => removeRange(tr, t, axis, r[axis][0], r[axis][1]));
/** 选中的往前 / 往后挪一格。能不能挪（到头了是 null） */
export function stepBy(editor: Editor, axis: Axis, dir: 1 | -1): (() => void) | null {
  const t = tableOfSelection(editor.state);
  if (!t) return null;
  const [x, y] = axis === 'row' ? t.rows : t.cols, [a, b] = blockOf(t.map, axis, x, y), to = stepOf(t.map, axis, a, b, dir);
  return to < 0 ? null : () => onSelection(editor, (tr, m) => { moveRange(tr, m, axis, a, b, to); });
}

export function Item({ icon, label, off, crit, onPick }: { icon: string; label: string; off?: boolean; crit?: boolean; onPick: () => void }) {
  return <button type="button" role="menuitem" className={cx('fmt-i', crit && 'crit')} disabled={off} onClick={onPick}><Icon name={icon} />{label}</button>;
}

function AxisItems({ editor, axis, onDone }: { editor: Editor; axis: Axis; onDone: () => void }) {
  const t = tableOfSelection(editor.state);
  if (!t) return null;
  const row = axis === 'row', [a, b] = row ? t.rows : t.cols, back = stepBy(editor, axis, -1), fwd = stepBy(editor, axis, 1);
  const go = (fn: () => void) => () => { fn(); onDone(); };
  return <>
    <Item icon={row ? 'up' : 'arrowleft'} label={row ? T.rowAbove : T.colLeft} onPick={go(() => insertBy(editor, axis, false))} />
    <Item icon={row ? 'arrowdown' : 'arrow'} label={row ? T.rowBelow : T.colRight} onPick={go(() => insertBy(editor, axis, true))} />
    <div className="fmt-d" />
    <Item icon={row ? 'moveup' : 'moveleft'} label={row ? T.rowUp : T.colToLeft} off={!back} onPick={go(() => back?.())} />
    <Item icon={row ? 'movedown' : 'moveright'} label={row ? T.rowDown : T.colToRight} off={!fwd} onPick={go(() => fwd?.())} />
    <div className="fmt-d" />
    {a === 0 ? <Item icon="h1" label={row ? T.headRow : T.headCol} onPick={go(() => { const c = editor.chain().focus(); (row ? c.toggleHeaderRow() : c.toggleHeaderColumn()).run(); })} /> : null}
    <Item icon="x" label={T.clearCells} onPick={go(() => { deleteCellSelection(editor.state, editor.view.dispatch); editor.commands.focus(); })} />
    <Item icon="trash" crit label={row ? T.delRows(b - a) : T.delCols(b - a)} onPick={go(() => removeBy(editor, axis))} />
  </>;
}

function TableItems({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const go = (fn: () => void) => () => { fn(); onDone(); };
  return <>
    <Item icon="h1" label={T.headRow} onPick={go(() => editor.chain().focus().toggleHeaderRow().run())} />
    <Item icon="h1" label={T.headCol} onPick={go(() => editor.chain().focus().toggleHeaderColumn().run())} />
    <div className="fmt-d" />
    <Item icon="x" label={T.clearCells} onPick={go(() => { deleteCellSelection(editor.state, editor.view.dispatch); editor.commands.focus(); })} />
    <Item icon="trash" crit label={T.delTable} onPick={go(() => editor.chain().focus().deleteTable().run())} />
  </>;
}
