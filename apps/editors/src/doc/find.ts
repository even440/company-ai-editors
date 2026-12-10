/**
 * 查找和替换（用户 2026-12-10：「文档不支持批量搜索替换内容」）。
 * 找到的地方用装饰（Decoration）标出来，不往正文里写任何东西，所以只读的人也能查找；替换是普通的改动，协同时别人马上看得到，能撤销。
 * 一个文字块（段落、标题、表格格子里的一段）里连着的字才算一处：跨段的找不到。块里的图片、软换行各占一个位置，用一个不会被搜到的字符顶着，
 * 这样「第几个字」和文档里的位置一一对上。
 * 状态放在插件里（要找的字、区分大小写、所有命中、当前是第几个），正文变了（自己改、别人改）就重找一遍。
 */
import { Extension, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface Hit { from: number; to: number }
export interface FindState { q: string; cs: boolean; hits: Hit[]; cur: number; deco: DecorationSet }
/** 一次最多标这么多处：再多界面上也数不过来，大文档里搜一个字时不至于卡住 */
export const FIND_MAX = 5000;
/** 块里不是字的东西（图片、软换行）占的位置 */
const LEAF = '￼';

export const findKey = new PluginKey<FindState>('caiFind');
const EMPTY: FindState = { q: '', cs: false, hits: [], cur: -1, deco: DecorationSet.empty };

/** 在正文里找 q：返回每一处的起止位置，按出现的先后 */
export function searchDoc(doc: PMNode, q: string, cs: boolean): Hit[] {
  const out: Hit[] = [];
  if (!q) return out;
  doc.descendants((node, pos) => {
    if (out.length >= FIND_MAX) return false;
    if (!node.isTextblock) return true;
    const raw = node.textBetween(0, node.content.size, undefined, LEAF);
    // 不区分大小写：都转成小写再比。极少数字符转小写后长度会变（位置就对不上了），这种块按原样比
    const fold = !cs && raw.toLowerCase().length === raw.length;
    const text = fold ? raw.toLowerCase() : raw, needle = fold ? q.toLowerCase() : q;
    for (let i = text.indexOf(needle); i >= 0 && out.length < FIND_MAX; i = text.indexOf(needle, i + needle.length)) out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    return false;
  });
  return out;
}

function build(doc: PMNode, q: string, cs: boolean, want: number | { at: number }): FindState {
  const hits = searchDoc(doc, q, cs);
  if (!hits.length) return { q, cs, hits, cur: -1, deco: DecorationSet.empty };
  // 当前这一处：指定了第几个就用它（越界了绕回来）；给的是位置就取那个位置后面最近的一处
  let cur = typeof want === 'number' ? want : hits.findIndex((h) => h.to > want.at);
  if (cur < 0 || cur >= hits.length) cur = typeof want === 'number' && want < 0 ? hits.length - 1 : 0;
  return { q, cs, hits, cur, deco: DecorationSet.create(doc, hits.map((h, i) => Decoration.inline(h.from, h.to, { class: i === cur ? 'find-hit find-cur' : 'find-hit' }))) };
}

type Meta = { q: string; cs: boolean; at: number } | { cur: number } | { clear: true };

export const Find = Extension.create({
  name: 'caiFind',
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => EMPTY,
        apply(tr, old) {
          const m = tr.getMeta(findKey) as Meta | undefined;
          if (m && 'clear' in m) return EMPTY;
          if (m && 'q' in m) return build(tr.doc, m.q, m.cs, { at: m.at });
          if (m && 'cur' in m) return old.q ? build(tr.doc, old.q, old.cs, m.cur) : old;
          // 正文变了：重找。当前是第几个不变——刚替换掉的那一处没了，后面的顶上来，正好是下一处
          if (tr.docChanged && old.q) return build(tr.doc, old.q, old.cs, old.cur < 0 ? 0 : old.cur);
          return old;
        },
      },
      props: { decorations: (state) => findKey.getState(state)?.deco ?? null },
    })];
  },
});

export const findState = (state: EditorState): FindState => findKey.getState(state) ?? EMPTY;

/** 开始找（或者换了要找的字）：当前这一处取光标后面最近的 */
export function setFind(editor: Editor, q: string, cs: boolean): FindState {
  const { state, view } = editor;
  view.dispatch(state.tr.setMeta(findKey, q ? { q, cs, at: state.selection.from } : { clear: true }).setMeta('addToHistory', false));
  return findState(editor.state);
}
/** 上一处 / 下一处，到头了绕回去 */
export function stepFind(editor: Editor, dir: 1 | -1): FindState {
  const st = findState(editor.state);
  if (!st.hits.length) return st;
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { cur: (st.cur + dir + st.hits.length) % st.hits.length }).setMeta('addToHistory', false));
  return findState(editor.state);
}
export function clearFind(editor: Editor): void {
  if (findState(editor.state).q) editor.view.dispatch(editor.state.tr.setMeta(findKey, { clear: true }).setMeta('addToHistory', false));
}

/** 把当前这一处换成 text（原来的加粗、颜色等样式留着）；返回换了没有 */
export function replaceOne(editor: Editor, text: string): boolean {
  const st = findState(editor.state), h = st.hits[st.cur];
  if (!h || !editor.isEditable) return false;
  editor.view.dispatch(editor.state.tr.insertText(text, h.from, h.to));
  return true;
}
/** 全部替换：一次改完（撤销一次全部退回），从后往前换，前面的位置不受影响。返回换了几处 */
export function replaceAll(editor: Editor, text: string): number {
  const st = findState(editor.state);
  if (!st.hits.length || !editor.isEditable) return 0;
  const tr = editor.state.tr;
  for (let i = st.hits.length - 1; i >= 0; i--) tr.insertText(text, st.hits[i].from, st.hits[i].to);
  editor.view.dispatch(tr);
  return st.hits.length;
}
