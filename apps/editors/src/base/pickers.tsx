/**
 * 带图标的选择框（2026-12-15，用户：「现在类型图标都没有」）：字段、字段类型、数据表、视图这些原来用浏览器自带的下拉框，里面画不了图标、几十项也没法搜。
 * 点开是一个面板：能搜索、能分组、每项前面有图标，上下键挑、回车选。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon, cx } from '../shell/ui';
import { Popover } from './cells';
import { BT } from './i18n';
import { FT, TYPE_GROUPS, type Field, type FieldType } from './model';
import { WT } from './i18n-wf';

export interface PickItem { id: string; label: string; icon?: string; tint?: string; group?: string; hint?: string }

/** 选一项。value 不在清单里（字段删了）时显示成没选，标红；clear 给了就多一项「不选」 */
export function PickOne({ items, value, onChange, placeholder, label, disabled, clear, width, className, bad }: {
  items: PickItem[]; value: string; onChange: (id: string) => void; placeholder: string; label?: string; disabled?: boolean; clear?: string; width?: number; className?: string; bad?: boolean }) {
  const [at, setAt] = useState<{ x: number; y: number; w: number } | null>(null);
  const cur = items.find((x) => x.id === value);
  return <>
    <button type="button" className={cx('input bs-one', className, (bad || (!!value && !cur)) && 'bad')} disabled={disabled} aria-label={label ?? placeholder} aria-haspopup="listbox" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 3, w: r.width }); }}>
      {cur?.icon ? <span className={cx('bs-one-ic', cur.tint && 'c-' + cur.tint)}><Icon name={cur.icon} /></span> : null}<span className={cx('bs-one-t', !cur && 'muted')}>{cur?.label ?? placeholder}</span><Icon name="down" className="bs-one-d" /></button>
    {at ? <PickList at={at} width={Math.max(width ?? 220, Math.min(at.w, 360))} items={clear !== undefined ? [{ id: '', label: clear }, ...items] : items} value={value} onPick={(id) => { onChange(id); setAt(null); }} onClose={() => setAt(null)} /> : null}
  </>;
}
/** 点开的那个面板：别的按钮（「添加条件」「加一步」）也直接用它 */
export function PickList({ at, items, value, onPick, onClose, width = 240, head }: { at: { x: number; y: number }; items: PickItem[]; value?: string; onPick: (id: string) => void; onClose: () => void; width?: number; head?: ReactNode }) {
  const [q, setQ] = useState(''), [hi, setHi] = useState(() => Math.max(0, items.findIndex((x) => x.id === value)));
  const list = useRef<HTMLDivElement>(null), many = items.length > 8;
  const shown = useMemo(() => { const k = q.trim().toLowerCase(); return k ? items.filter((x) => x.label.toLowerCase().includes(k) || x.group?.toLowerCase().includes(k)) : items; }, [items, q]);
  useEffect(() => { list.current?.querySelector('.hi')?.scrollIntoView({ block: 'nearest' }); }, [hi]);
  // 没有搜索框时焦点放在清单上，上下键才收得到
  useEffect(() => { if (!many) list.current?.focus({ preventScroll: true }); }, [many]);
  const key = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); if (shown.length) setHi((i) => (i + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length); }
    else if (e.key === 'Enter' && shown[hi]) { e.preventDefault(); e.stopPropagation(); onPick(shown[hi].id); }
  };
  return <Popover at={at} onClose={onClose} width={width} className="bs-plist">
    {head}
    {many ? <input className="input bs-pop-q" placeholder={WT.search} value={q} autoFocus onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={key} /> : null}
    <div ref={list} className="bs-pop-list" role="listbox" tabIndex={-1} onKeyDown={key}>{shown.map((x, i) => <div key={x.id || '-'} className="bs-pick">
      {x.group && x.group !== shown[i - 1]?.group ? <div className="dmenu-l">{x.group}</div> : null}
      <button type="button" role="option" aria-selected={x.id === value} className={cx('dmenu-i', x.id === value && 'on', i === hi && 'hi')} onMouseMove={() => setHi(i)} onClick={() => onPick(x.id)}>
        {x.icon ? <span className={cx('bs-one-ic', x.tint && 'c-' + x.tint)}><Icon name={x.icon} /></span> : null}<span>{x.label}</span>{x.hint ? <em>{x.hint}</em> : null}{x.id === value ? <Icon name="check" /> : null}</button>
    </div>)}{shown.length ? null : <div className="dmenu-l">{BT.noMatch}</div>}</div>
  </Popover>;
}

export const fieldItem = (f: Field): PickItem => ({ id: f.id, label: f.name, icon: FT[f.type][0] });
/** 选一个字段 */
export function FieldPick({ fields, ...rest }: { fields: Field[] } & Omit<Parameters<typeof PickOne>[0], 'items'>) {
  const items = useMemo(() => fields.map(fieldItem), [fields]);
  return <PickOne items={items} {...rest} />;
}
const TYPE_ITEMS: PickItem[] = TYPE_GROUPS.flatMap(([group, list]) => list.map((k) => ({ id: k, label: FT[k][1], icon: FT[k][0], group })));
/** 选字段类型：分三组、每项前面有图标（照 Lark 的「字段类型」） */
export function TypePick({ value, onChange }: { value: FieldType; onChange: (t: FieldType) => void }) {
  return <PickOne className="wide" items={TYPE_ITEMS} value={value} onChange={(v) => onChange(v as FieldType)} placeholder={FT.text[1]} width={300} />;
}
/** 选一张数据表 */
export function TablePick({ tables, hint, ...rest }: { tables: { id: string; name: string }[]; hint?: (id: string) => string } & Omit<Parameters<typeof PickOne>[0], 'items'>) {
  return <PickOne items={tables.map((t) => ({ id: t.id, label: t.name + (hint?.(t.id) ?? ''), icon: 'vt-grid', tint: 'blue' }))} {...rest} />;
}
