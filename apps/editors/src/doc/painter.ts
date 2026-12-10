/**
 * 格式刷（用户 2026-12-10：「文档没有格式刷」）。和 Word 的用法一样：
 * 光标放在（或者选中）带格式的文字上，点一下「格式刷」，再去选中要改的文字，松手就刷上；双击「格式刷」可以连着刷几处，按 Esc 或再点一下结束。
 * 刷的是文字上的样式（加粗、斜体、下划线、删除线、字体、字号、颜色、底纹……，链接不算）和段落的对齐、行距：
 * - 选中一段文字：这段文字换成刷子上的样式；整段都选中了的段落，对齐和行距也跟着换；
 * - 只是点了一下：点到的那个词换样式，所在的段落换对齐和行距。
 * 一次刷是一步改动，撤销一次退回。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { Mark, Node as PMNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';

/** 刷子上带的格式 */
export interface Brush { marks: readonly Mark[]; block: Record<string, unknown> }
/** 段落上跟着刷的属性 */
const BLOCK_ATTRS = ['textAlign', 'lineHeight'] as const;
/** 不跟着刷的文字标记：链接是内容，不是格式 */
const SKIP = new Set(['link']);

/** 取光标处（有选区时取选区里第一个字）的格式 */
export function pickFormat(state: EditorState): Brush {
  const { from, to, empty, $from } = state.selection;
  let marks: readonly Mark[] | null = null;
  if (empty) marks = state.storedMarks ?? $from.marks();
  else state.doc.nodesBetween(from, to, (n) => { if (marks) return false; if (n.isText) marks = n.marks; return !marks; });
  const block: Record<string, unknown> = {}, parent = $from.parent;
  for (const k of BLOCK_ATTRS) if (parent.type.spec.attrs && k in parent.type.spec.attrs) block[k] = parent.attrs[k] ?? null;
  return { marks: (marks ?? []).filter((m) => !SKIP.has(m.type.name)), block };
}

/** 光标所在的那个词（中文按分词算一个词）；光标不在字上（空段落、标点旁边的空白）时没有 */
function wordAt(state: EditorState): { from: number; to: number } | null {
  const { $from } = state.selection, block = $from.parent;
  if (!block.isTextblock) return null;
  const text = block.textBetween(0, block.content.size, undefined, '￼'), at = $from.parentOffset, start = $from.start();
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: 'word' }) => { segment(s: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }> } }).Segmenter;
  if (Seg) {
    for (const s of new Seg(undefined, { granularity: 'word' }).segment(text)) {
      if (s.index <= at && at <= s.index + s.segment.length && s.isWordLike) return { from: start + s.index, to: start + s.index + s.segment.length };
    }
    return null;
  }
  // 没有分词的老浏览器：按字母、数字连着的一段算
  const isW = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
  let a = at, b = at;
  while (isW(text[a - 1])) a--;
  while (isW(text[b])) b++;
  return a === b ? null : { from: start + a, to: start + b };
}

/** 把刷子上的格式刷到现在的选区上；没有可刷的地方返回 null */
export function applyFormat(state: EditorState, brush: Brush): Transaction | null {
  const sel = state.selection, tr = state.tr;
  const range = sel.empty ? wordAt(state) : { from: sel.from, to: sel.to };
  if (range) {
    for (const type of Object.values(state.schema.marks)) if (!SKIP.has(type.name)) tr.removeMark(range.from, range.to, type);
    for (const m of brush.marks) tr.addMark(range.from, range.to, m);
  }
  // 段落的对齐、行距：只点了一下就是光标所在的段落；选了一段就是整段都在选区里的那些
  const setBlock = (node: PMNode, pos: number) => {
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(brush.block)) if (node.type.spec.attrs && k in node.type.spec.attrs && (node.attrs[k] ?? null) !== v) patch[k] = v;
    if (Object.keys(patch).length) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch });
  };
  if (sel.empty) { if (sel.$from.parent.isTextblock && sel.$from.depth > 0) setBlock(sel.$from.parent, sel.$from.before()); }
  else state.doc.nodesBetween(sel.from, sel.to, (node, pos) => { if (!node.isTextblock) return true; if (sel.from <= pos + 1 && sel.to >= pos + node.nodeSize - 1 && node.content.size > 0) setBlock(node, pos); return false; });
  return tr.docChanged ? tr : null;
}

/**
 * 格式刷的状态：off 没在用，once 刷一次就收，lock 一直刷到按 Esc。
 * 拿着刷子时在正文里松开鼠标（或抬起手指）就刷到当时的选区上
 */
export function usePainter(editor: Editor | null): { mode: 'off' | 'once' | 'lock'; toggle: () => void; lock: () => void } {
  const [mode, setMode] = useState<'off' | 'once' | 'lock'>('off');
  const brush = useRef<Brush | null>(null), modeRef = useRef(mode);
  modeRef.current = mode;
  const stop = useCallback(() => { brush.current = null; setMode('off'); }, []);
  const start = useCallback((m: 'once' | 'lock') => { if (!editor || editor.isDestroyed) return; brush.current = pickFormat(editor.state); setMode(m); }, [editor]);
  const toggle = useCallback(() => { if (modeRef.current === 'off') start('once'); else stop(); }, [start, stop]);
  const lock = useCallback(() => start('lock'), [start]);
  // 编辑器换了（协同连接重建）、不能改了：收起刷子
  useEffect(() => stop, [editor, stop]);
  useEffect(() => {
    if (mode === 'off' || !editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    dom.classList.add('painting');
    const paint = () => window.setTimeout(() => {
      if (!brush.current || editor.isDestroyed || !editor.isEditable) { stop(); return; }
      const tr = applyFormat(editor.state, brush.current);
      if (tr) editor.view.dispatch(tr.scrollIntoView());
      if (modeRef.current === 'once') stop();
    }, 0);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); stop(); } };
    dom.addEventListener('mouseup', paint); dom.addEventListener('touchend', paint);
    window.addEventListener('keydown', key, true);
    return () => { dom.classList.remove('painting'); dom.removeEventListener('mouseup', paint); dom.removeEventListener('touchend', paint); window.removeEventListener('keydown', key, true); };
  }, [mode, editor, stop]);
  return { mode, toggle, lock };
}
