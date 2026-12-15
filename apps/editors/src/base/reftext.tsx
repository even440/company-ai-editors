/**
 * 工作流里「引用前面步骤的值」的几个控件：
 * - RefPick：从前面每一步里挑一个字段；
 * - RefText：能写字、中间夹着引用标签的输入框。存的是普通文字，引用写成 {{步骤.字段}}（wf.ts 的 TOKEN）。
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon, cx } from '../shell/ui';
import { WT } from './i18n-wf';
import { FT, isLink, isNumeric, isStampType, isUserType, type Field } from './model';
import { PickList, PickOne, type PickItem } from './pickers';
import { TOKEN, refOf, resolveRef, type RefExtra, type Source } from './wf';

const EXTRA: Record<RefExtra, [icon: string, label: string]> = { '#by': ['ft-user', WT.refBy], '#now': ['ft-created', WT.refNow], '#today': ['ft-date', WT.refToday], '#count': ['ft-number', WT.refCount] };
/** 能引用的全部，按步骤分组。name 是步骤在界面上叫什么；ok 挑得进去的 */
export function refItems(sources: Source[], name: (id: string) => string, ok?: (x: { field: Field | null; extra: RefExtra | null }) => boolean): PickItem[] {
  return sources.flatMap((s) => [
    ...s.extra.filter((x) => !ok || ok({ field: null, extra: x })).map((x): PickItem => ({ id: refOf(s.id, x), label: EXTRA[x][1], icon: EXTRA[x][0], group: name(s.id) })),
    ...(s.table?.fields ?? []).filter((f) => f.type !== 'button' && (!ok || ok({ field: f, extra: null }))).map((f): PickItem => ({ id: refOf(s.id, f.id), label: f.name, icon: FT[f.type][0], group: name(s.id) })),
  ]);
}
/** 一个引用在标签上写什么：步骤 · 字段 */
export function refLabel(ref: string, sources: Source[], name: (id: string) => string): { text: string; icon: string; gone: boolean } {
  const x = resolveRef(ref, sources); if (!x) return { text: WT.refGone, icon: 'x', gone: true };
  return { text: `${name(x.src.id)} · ${x.field ? x.field.name : EXTRA[x.extra!][1]}`, icon: x.field ? FT[x.field.type][0] : EXTRA[x.extra!][0], gone: false };
}
/** 一个引用能不能填进这个字段：人只能填人、关联只能填同一张表的关联，别的能写成文字的都行 */
export function refFits(to: Field): (x: { field: Field | null; extra: RefExtra | null }) => boolean {
  return ({ field: f, extra }) => {
    if (isUserType(to.type)) return extra === '#by' || (!!f && isUserType(f.type));
    if (to.type === 'date') return extra === '#now' || extra === '#today' || (!!f && (f.type === 'date' || isStampType(f.type) || f.type === 'formula' || f.type === 'lookup'));
    if (isNumeric(to.type)) return extra === '#count' || (!!f && (isNumeric(f.type) || f.type === 'formula' || f.type === 'lookup' || f.type === 'text'));
    if (isLink(to.type)) return !!f && isLink(f.type) && f.to === to.to;
    if (to.type === 'attach' || to.type === 'sign' || to.type === 'group' || to.type === 'check') return f?.type === to.type;
    if (to.type === 'multi' || to.type === 'select' || to.type === 'stage') return !!f && ['multi', 'select', 'stage', 'text', 'lookup', 'formula'].includes(f.type);
    return true;
  };
}

export function RefPick({ sources, name, value, onChange, ok, placeholder }: { sources: Source[]; name: (id: string) => string; value: string; onChange: (v: string) => void; ok?: Parameters<typeof refItems>[2]; placeholder?: string }) {
  const items = useMemo(() => refItems(sources, name, ok), [sources, name, ok]);
  // 按钮上把步骤也写出来，不然几步都有「名称」时分不清
  return <PickOne items={items.map((x) => (x.id === value ? { ...x, label: `${x.group} · ${x.label}` } : x))} value={value} onChange={onChange} placeholder={placeholder ?? WT.src} width={280} />;
}

const toText = (root: Node): string => {
  let out = '';
  root.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) { out += n.textContent ?? ''; return; }
    if (!(n instanceof HTMLElement)) return;
    if (n.dataset.ref) { out += `{{${n.dataset.ref}}}`; return; }
    if (n.tagName === 'BR') { out += '\n'; return; }
    if (n.tagName === 'DIV' || n.tagName === 'P') out += (out && !out.endsWith('\n') ? '\n' : '');
    out += toText(n);
  });
  return out;
};
export function RefText({ value, onChange, sources, name, placeholder, multi, mono, label }: { value: string; onChange: (v: string) => void; sources: Source[]; name: (id: string) => string; placeholder?: string; multi?: boolean; mono?: boolean; label: string }) {
  const box = useRef<HTMLDivElement>(null), mine = useRef<string | null>(null), caret = useRef<Range | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const chip = (ref: string) => { const l = refLabel(ref, sources, name), el = document.createElement('span'); el.className = cx('chip bs-ref', l.gone && 'gone'); el.contentEditable = 'false'; el.dataset.ref = ref; el.textContent = l.text; return el; };
  const sig = sources.map((s) => s.id + name(s.id) + (s.table?.fields.length ?? 0)).join();
  // 自己打字改出来的不重画（光标会跳）；换了一步、前面的步骤变了才重画
  const drawn = useRef('');
  useLayoutEffect(() => {
    const el = box.current; if (!el || (mine.current === value && drawn.current === sig)) return;
    mine.current = value; drawn.current = sig; el.textContent = '';
    let i = 0; for (const m of value.matchAll(TOKEN)) { if (m.index > i) el.append(value.slice(i, m.index)); el.append(chip(m[1])); i = m.index + m[0].length; }
    if (i < value.length) el.append(value.slice(i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, sig]);
  const read = () => { const el = box.current; if (!el) return; let t = toText(el).replace(/ /g, ' '); if (t.endsWith('\n')) t = t.slice(0, -1); if (!multi) t = t.replace(/\n/g, ' '); mine.current = t; onChange(t); };
  const keep = () => { const s = window.getSelection(); if (s?.rangeCount && box.current?.contains(s.anchorNode)) caret.current = s.getRangeAt(0).cloneRange(); };
  const insert = (ref: string) => {
    const el = box.current; if (!el) return; setAt(null);
    const r = caret.current && el.contains(caret.current.startContainer) ? caret.current : (() => { const x = document.createRange(); x.selectNodeContents(el); x.collapse(false); return x; })();
    const node = chip(ref); r.deleteContents(); r.insertNode(node); r.setStartAfter(node); r.collapse(true);
    el.focus(); const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(r); caret.current = r.cloneRange(); read();
  };
  return <div className={cx('bs-rt', multi && 'multi', mono && 'mono')}>
    <div ref={box} className="input bs-rt-b" contentEditable suppressContentEditableWarning role="textbox" aria-multiline={multi} aria-label={label} data-ph={value ? undefined : placeholder} spellCheck={false}
      onInput={read} onKeyUp={keep} onMouseUp={keep} onBlur={keep}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (multi) document.execCommand('insertLineBreak'); } }}
      onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />
    <button type="button" className="btn ghost sm icon-only" title={WT.insTip} aria-label={WT.ins} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setAt({ x: b.right - 280, y: b.bottom + 3 }); }}><Icon name="plus" /></button>
    {at ? <PickList at={at} width={280} items={refItems(sources, name)} onPick={insert} onClose={() => setAt(null)} /> : null}
  </div>;
}
