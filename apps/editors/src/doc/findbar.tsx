/**
 * 查找替换的面板（find.ts 是找和换本身）：浮在正文右上角，不挡工具栏。
 * 上面一行查找：输入框、「第几处 / 共几处」、区分大小写、上一处、下一处、关闭；能改的人下面多一行替换：输入框、替换、全部替换。
 * 回车下一处、Shift+回车上一处、Esc 关闭；在替换框里回车是替换当前这一处。关掉面板就不再标着找到的地方。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { Icon, cx, toast } from '../shell/ui';
import { FIND_MAX, clearFind, findState, replaceAll, replaceOne, setFind, stepFind } from './find';
import { T } from './i18n';

/** 打开面板时带进去的字：选中的一小段、不跨行的文字 */
export function findSeed(editor: Editor): string {
  const { from, to } = editor.state.selection;
  if (from === to) return '';
  const text = editor.state.doc.textBetween(from, to, '\n');
  return text.length <= 80 && !text.includes('\n') ? text : '';
}

export function FindBar({ editor, seed, focus, seq, onClose }: { editor: Editor; seed: string; focus: 'find' | 'replace'; seq: number; onClose: () => void }) {
  const [q, setQ] = useState(seed), [cs, setCs] = useState(false), [rep, setRep] = useState('');
  const st = useEditorState({ editor, selector: ({ editor: e }) => { const s = findState(e.state); return { n: s.hits.length, cur: s.cur, from: s.hits[s.cur]?.from ?? -1 }; } });
  const findIn = useRef<HTMLInputElement>(null), repIn = useRef<HTMLInputElement>(null);
  const canEdit = editor.isEditable;

  // 要找的字、大小写变了就重找；面板关了（或编辑器换了）清掉
  useEffect(() => { setFind(editor, q, cs); }, [editor, q, cs]);
  useEffect(() => () => { if (!editor.isDestroyed) clearFind(editor); }, [editor]);
  // 打开、又按了一次快捷键（seq 加一）：换上新选中的字，焦点回到输入框
  useEffect(() => { if (seed) setQ(seed); const el = focus === 'replace' && canEdit ? repIn.current : findIn.current; el?.focus(); el?.select(); }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps
  // 当前这一处滚到看得见的地方（等装饰画出来）
  useEffect(() => {
    if (st.from < 0) return;
    const t = requestAnimationFrame(() => editor.view.dom.querySelector('.find-cur')?.scrollIntoView({ block: 'center', inline: 'nearest' }));
    return () => cancelAnimationFrame(t);
  }, [editor, st.from, st.cur]);

  const step = useCallback((dir: 1 | -1) => { stepFind(editor, dir); }, [editor]);
  const one = () => { if (!replaceOne(editor, rep)) toast(T.findNone); };
  const all = () => { const n = replaceAll(editor, rep); toast(n ? T.replaced(n) : T.findNone); };
  const keys = (e: React.KeyboardEvent, enter: () => void) => {
    if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) step(-1); else enter(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
  };
  const count = !q ? '' : st.n ? `${st.cur + 1} / ${st.n >= FIND_MAX ? FIND_MAX + '+' : st.n}` : T.findNone;

  return (
    <div className="find-bar" role="search" aria-label={T.find}>
      <div className="find-row">
        <label className="find-in"><Icon name="search" />
          <input ref={findIn} className="input" value={q} placeholder={T.findPh} aria-label={T.findPh} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => keys(e, () => step(1))} />
          <span className={cx('find-n', q && !st.n && 'none')} aria-live="polite">{count}</span>
        </label>
        <button type="button" className={cx('tt ico', cs && 'on')} aria-pressed={cs} title={T.findCase} aria-label={T.findCase} onClick={() => setCs((v) => !v)}><span className="find-aa" aria-hidden="true">Aa</span></button>
        <button type="button" className="tt ico" disabled={!st.n} title={T.findPrev} aria-label={T.findPrev} onClick={() => step(-1)}><Icon name="up" /></button>
        <button type="button" className="tt ico" disabled={!st.n} title={T.findNext} aria-label={T.findNext} onClick={() => step(1)}><Icon name="arrowdown" /></button>
        <button type="button" className="tt ico" title={T.findClose} aria-label={T.findClose} onClick={onClose}><Icon name="x" /></button>
      </div>
      {canEdit ? <div className="find-row">
        <label className="find-in"><Icon name="pen" />
          <input ref={repIn} className="input" value={rep} placeholder={T.replacePh} aria-label={T.replacePh} onChange={(e) => setRep(e.target.value)} onKeyDown={(e) => keys(e, one)} />
        </label>
        <button type="button" className="btn sm" disabled={!st.n} onClick={one}>{T.replace}</button>
        <button type="button" className="btn sm" disabled={!st.n} onClick={all}>{T.replaceAll}</button>
      </div> : null}
    </div>
  );
}
