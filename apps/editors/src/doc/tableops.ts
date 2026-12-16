/**
 * 表格的行和列：插入、删除、挪位置（用户 2026-12-16：「在线文档中的表格支持插入行、列；删除行、列，还有支持拖动位置」）。
 * 只算文档怎么变，不碰界面（界面是 tablehandles.tsx 和 tabletools.tsx），自测在 tools/check-doc.mjs。
 *
 * 为什么不直接用表格扩展自带的命令：
 * - 挪位置：自带的 moveTableRow / moveTableColumn 把整张表换成一张新的——协同时别人正在这张表里打的字、整张表上的评论都算「被删了」。
 *   这里只删掉、插回要挪的那几行（列是每行里那几个格子），别的格子还是原来的节点，协同那边（y-tiptap 按节点认人）也不动它们。
 * - 插入：每列都拖过宽度的表里插一列，自带的命令不给新的列宽度，它窄得只剩一条缝，这里给一个。别的列宽不用管：
 *   插出来的、挪过的格子缺了 colwidth 时，表格扩展改完会自己照同一列别的格子补上（fixTables）。
 *
 * 合并过的格子：跨着几行的格子把这几行连在一起，挪的时候一起走（blockOf），也不能把别的行插到它中间（dropsOf）。列同理。
 */
import type { Node as PMNode, NodeType } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { TextSelection } from '@tiptap/pm/state';
import { CellSelection, TableMap, addColumn, addRow, isInTable, removeColumn, removeRow, selectedRect, tableNodeTypes } from '@tiptap/pm/tables';

export type Axis = 'row' | 'col';
/** 一张表：pos 是表格节点的位置，start 是它里面的开头（TableMap 里的位置都从这里数） */
export interface TableAt { pos: number; start: number; table: PMNode; map: TableMap }

/** 每列都有宽度的表里新插的一列多宽（像素） */
const NEW_COL = 120;

export function tableAt(doc: PMNode, pos: number): TableAt | null {
  const table = pos >= 0 && pos < doc.content.size ? doc.nodeAt(pos) : null;
  return table?.type.spec.tableRole === 'table' ? { pos, start: pos + 1, table, map: TableMap.get(table) } : null;
}

/** 光标所在（或选中的格子所在）的表，和选中了哪几行、哪几列（左闭右开） */
export function tableOfSelection(state: EditorState): (TableAt & { rows: [number, number]; cols: [number, number] }) | null {
  if (!isInTable(state)) return null;
  const r = selectedRect(state);
  return { pos: r.tableStart - 1, start: r.tableStart, table: r.table, map: r.map, rows: [r.top, r.bottom], cols: [r.left, r.right] };
}

export const sizeOf = (map: TableMap, axis: Axis) => (axis === 'row' ? map.height : map.width);

/** 表里每个格子在这个方向上占的范围（合并过的只算一次） */
function spans(map: TableMap, axis: Axis): [number, number][] {
  return [...new Set(map.map)].map((p) => { const r = map.findCell(p); return axis === 'row' ? [r.top, r.bottom] : [r.left, r.right]; });
}

/** 要挪的是 [a, b)：有格子跨出去的，连着它占的那几行（列）一起算进来 */
export function blockOf(map: TableMap, axis: Axis, a: number, b: number): [number, number] {
  const all = spans(map, axis);
  for (let again = true; again;) {
    again = false;
    for (const [x, y] of all) if (x < b && y > a && (x < a || y > b)) { a = Math.min(a, x); b = Math.max(b, y); again = true; }
  }
  return [a, b];
}

/** 第 i 条线（第 i 行 / 列的前面，最后一条是末尾）能不能放东西：有合并的格子压在线上就不能 */
export function dropsOf(map: TableMap, axis: Axis): boolean[] {
  const ok = new Array<boolean>(sizeOf(map, axis) + 1).fill(true);
  for (const [x, y] of spans(map, axis)) for (let i = x + 1; i < y; i++) ok[i] = false;
  return ok;
}

/** 往前（dir -1）或往后（1）挪一格落在哪条线上；已经到头了是 -1 */
export function stepOf(map: TableMap, axis: Axis, a: number, b: number, dir: 1 | -1): number {
  const ok = dropsOf(map, axis);
  for (let i = dir < 0 ? a - 1 : b + 1; i >= 0 && i < ok.length; i += dir) if (ok[i]) return i;
  return -1;
}

/* ---------- 插入、删除 ---------- */

/** 第一行的格子是不是都记着宽度（页面上的列宽看第一行） */
function allSized(table: PMNode): boolean {
  let ok = true;
  table.firstChild?.forEach((c) => { const w = c.attrs.colwidth as number[] | null; if (!w?.length || !w.every(Boolean)) ok = false; });
  return ok;
}

const rectOf = (t: TableAt) => ({ map: t.map, table: t.table, tableStart: t.start, left: 0, top: 0, right: t.map.width, bottom: t.map.height });

/** 在第 at 条线上插一行 / 一列，光标放进新的第一个格子，接着就能打字 */
export function insertAt(tr: Transaction, t: TableAt, axis: Axis, at: number): void {
  if (axis === 'row') addRow(tr, rectOf(t), at); else addColumn(tr, rectOf(t), at);
  const n = tableAt(tr.doc, t.pos)!;
  const cell = axis === 'row' ? n.map.map[at * n.map.width] : n.map.map[at];
  if (axis === 'col' && allSized(t.table)) {
    const { colspan, colwidth } = n.table.nodeAt(cell)!.attrs, i = at - n.map.colCount(cell);
    tr.setNodeAttribute(n.start + cell, 'colwidth', Array.from({ length: colspan }, (_, j) => (j === i ? NEW_COL : colwidth?.[j] ?? 0)));
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(n.start + cell + 1)));
}

/** 删掉 [a, b) 这几行 / 列；全删就是删掉整张表 */
export function removeRange(tr: Transaction, t: TableAt, axis: Axis, a: number, b: number): void {
  if (a <= 0 && b >= sizeOf(t.map, axis)) { tr.delete(t.pos, t.pos + t.table.nodeSize); return; }
  for (let i = b - 1; i >= a; i--) {
    const now = tableAt(tr.doc, t.pos)!;
    if (axis === 'row') removeRow(tr, rectOf(now), i); else removeColumn(tr, rectOf(now), i);
  }
}

/* ---------- 挪位置 ---------- */

/** 挪动时一段内容从哪儿到哪儿（改之前的位置）、往后移了多少。放在事务上给评论用：原文没有被删，只是换了地方（comments.ts） */
export interface Moved { from: number; to: number; by: number }
export const MOVED = 'caiTableMoved';

/**
 * 标题行、标题列是格子的类型（tableHeader）：开头的 h 行、w 列是标题，别的都不是，这种规整的表挪完以后还是开头的 h 行、w 列是标题
 * （把第三行拖到最上面，它就成了标题行，原来的标题行变成普通行）。标题格子散在别处的表不管，格子带着自己的类型走
 */
function headsOf(t: TableAt, head: NodeType): { h: number; w: number } | null {
  const { map, table } = t, is = (r: number, c: number) => table.nodeAt(map.map[r * map.width + c])?.type === head;
  let h = 0, w = 0;
  while (h < map.height && Array.from({ length: map.width }, (_, c) => c).every((c) => is(h, c))) h++;
  if (h === map.height) return null;
  while (w < map.width && Array.from({ length: map.height }, (_, r) => r).every((r) => is(r, w))) w++;
  if (!h && !w) return null;
  for (let r = h; r < map.height; r++) for (let c = w; c < map.width; c++) if (is(r, c)) return null;
  return { h, w };
}

/** 把 [a, b) 挪到第 to 条线上，挪完选中它们。放不下去（落在自己里面、合并的格子压着线、会把合并的格子拆开）返回 false，什么都不动 */
export function moveRange(tr: Transaction, t: TableAt, axis: Axis, a: number, b: number, to: number): boolean {
  const { map, table, start } = t, size = sizeOf(map, axis);
  if (a < 0 || b > size || a >= b || to < 0 || to > size || (to >= a && to <= b) || !dropsOf(map, axis)[to]) return false;
  const [x, y] = blockOf(map, axis, a, b);
  if (x !== a || y !== b) return false;
  const { header_cell: head, cell: plain } = tableNodeTypes(table.type.schema), heads = headsOf(t, head);
  const moved: Moved[] = [];
  /** 把 pa..pb 这一段挪到 pt */
  const shift = (pa: number, pb: number, pt: number, nodes: PMNode[]) => {
    const at = pt > pa ? pt - (pb - pa) : pt;
    if (at === pa) return;
    tr.delete(pa, pb).insert(at, nodes);
    moved.push({ from: pa, to: pb, by: at - pa });
  };
  /** 每一行的位置，最后多一个是表格的末尾 */
  const rowPos = [start];
  table.forEach((row) => { rowPos.push(rowPos[rowPos.length - 1] + row.nodeSize); });
  if (axis === 'row') {
    shift(rowPos[a], rowPos[b], rowPos[to], Array.from({ length: b - a }, (_, i) => table.child(a + i)));
  } else {
    // 一行里挪来挪去总长不变，所以每一行的位置一直是准的
    for (let r = 0; r < map.height; r++) {
      const row = table.child(r), nodes: PMNode[] = [];
      let pa = -1, pb = -1, pt = -1;
      row.forEach((cell, off) => {
        const p = rowPos[r] + 1 + off, col = map.colCount(p - start);
        if (col >= a && col < b) { if (pa < 0) pa = p; pb = p + cell.nodeSize; nodes.push(cell); }
        if (pt < 0 && col >= to) pt = p;
      });
      if (nodes.length) shift(pa, pb, pt < 0 ? rowPos[r] + row.nodeSize - 1 : pt, nodes);
    }
  }
  if (!moved.length) return false;
  if (heads) {
    const n = tableAt(tr.doc, t.pos)!;
    for (const p of new Set(n.map.map)) {
      const r = n.map.findCell(p), cell = n.table.nodeAt(p)!, type = r.top < heads.h || r.left < heads.w ? head : plain;
      if (cell.type !== type) tr.setNodeMarkup(n.start + p, type, cell.attrs);
    }
  }
  tr.setMeta(MOVED, moved);
  const at = to > a ? to - (b - a) : to;
  selectRange(tr, t.pos, axis, at, at + b - a);
  return true;
}

/** 选中 [a, b) 这几行 / 列 */
export function selectRange(tr: Transaction, pos: number, axis: Axis, a: number, b: number): void {
  const t = tableAt(tr.doc, pos);
  if (!t) return;
  const { map, start } = t;
  const first = axis === 'row' ? a * map.width : a, last = axis === 'row' ? b * map.width - 1 : (map.height - 1) * map.width + b - 1;
  tr.setSelection(CellSelection.create(tr.doc, start + map.map[first], start + map.map[last]));
}
