/** 筛选条件的一行，和工具栏上筛选、分组、排序、填色的面板（照 Lark：点工具栏的按钮，面板贴着按钮弹出来） */
import { useEffect, useRef, useState } from 'react';
import { Icon, cx } from '../shell/ui';
import { Picker, Popover, UserAv } from './cells';
import { BT } from './i18n';
import { WT } from './i18n-wf';
import * as M from './model';
import { FieldPick, PickOne } from './pickers';

const OP_ITEMS = M.OPS.map(([id, label]) => ({ id, label }));
/** 一种字段用得上哪些条件：选项、人员、复选框比大小没有意义 */
export const opsFor = (f: M.Field | undefined) => OP_ITEMS.filter((o) => !f || !['gt', 'lt'].includes(o.id) || !(M.isOptType(f.type) || M.isUserType(f.type) || M.isListType(f.type) || ['check', 'attach', 'sign', 'location'].includes(f.type)));

/**
 * 条件右边的值：单选、多选、流程是勾选项（可以勾几个），人员是从名单里挑，复选框是「是 / 否」，日期是日期框，
 * 别的是输入框，停下来 300 毫秒后才应用，避免每敲一个字就重算
 */
export function ValueInput({ f, users, val, vals, onChange }: { f: M.Field | undefined; users: M.UserMap; val: string; vals?: string[]; onChange: (v: { val: string; vals?: string[] }) => void }) {
  const [text, setText] = useState(val), [pick, setPick] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setText(val); }, [f?.id, val]);
  const opts: boolean = M.hasOpts(f), people = !!f && M.isUserType(f.type);
  const open = (e: React.MouseEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); setPick({ x: r.left, y: r.bottom + 2 }); };
  if (opts && f) {
    const chosen = (vals?.length ? vals : [val]).filter(Boolean);
    return <>
      <button type="button" className="input bs-fvals" aria-label={BT.pickOpts} onClick={open}>{chosen.length ? chosen.map((x) => <span key={x} className={cx('chip', 'c-' + M.optColor(f, x))}>{x}</span>) : <span className="muted">{BT.pickOpts}</span>}</button>
      {pick ? <Picker f={{ ...f, type: 'multi' }} v={chosen} users={users} at={pick} onChange={(v) => { const list = (Array.isArray(v) ? v : []).map(String); onChange({ val: list[0] ?? '', ...(list.length > 1 ? { vals: list } : {}) }); }} onClose={() => setPick(null)} /> : null}
    </>;
  }
  if (people && f) {
    const u = users.get(val) ?? [...users.values()].find((x) => x.name === val);
    return <>
      <button type="button" className="input bs-fvals" aria-label={BT.pickUsers} onClick={open}>{val ? <><UserAv u={u} name={val} />{u?.name ?? val}</> : <span className="muted">{BT.pickUsers}</span>}</button>
      {pick ? <Picker f={f} v={u?.id ?? val} users={users} at={pick} onChange={(v) => onChange({ val: String(v ?? '') })} onClose={() => setPick(null)} /> : null}
    </>;
  }
  if (f?.type === 'check') return <PickOne className="bs-val" items={[{ id: '是', label: BT.yes }, { id: '否', label: BT.no }]} value={val} placeholder={WT.value} width={120} onChange={(v) => onChange({ val: v })} />;
  const put = (v: string) => { if (timer.current) clearTimeout(timer.current); onChange({ val: v }); };
  const date = f && (f.type === 'date' || M.isStampType(f.type));
  return <input className="input bs-val" aria-label={WT.value} placeholder={WT.value} type={date ? 'date' : 'text'} value={date ? text.slice(0, 10) : text} onChange={(e) => { const v = e.target.value; setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => onChange({ val: v }), 300); }} onBlur={() => { if (text !== val) put(text); }} onKeyDown={(e) => { if (e.key === 'Enter') put(text); }} />;
}

/** 一个条件：字段 / 条件 / 值 */
export function CondRow({ c, users, flt, onChange, onRemove, lead }: { c: M.Content; users: M.UserMap; flt: M.Filter; onChange: (f: M.Filter) => void; onRemove?: () => void; lead?: React.ReactNode }) {
  const f = M.fld(c, flt.fid);
  return <div className="row bs-frow">
    {lead}
    {/* 换字段时值清掉：上一个字段的选项、文字放到这个字段上没有意义 */}
    <FieldPick fields={c.fields.filter((x) => x.type !== 'button')} value={flt.fid} placeholder={WT.pickField} onChange={(fid) => { const nf = M.fld(c, fid), ops = opsFor(nf), choice: boolean = M.hasOpts(nf), op = nf && (choice || M.isUserType(nf.type) || nf.type === 'check') && flt.op === 'has' ? 'eq' : flt.op; onChange({ fid, op: ops.some((o) => o.id === op) ? op : 'eq', val: '' }); }} />
    <PickOne className="bs-op" items={opsFor(f)} value={flt.op} placeholder={WT.cond} width={140} onChange={(op) => onChange({ ...flt, op: op as M.FilterOp })} />
    {M.opNoVal(flt.op) ? null : <ValueInput f={f} users={users} val={flt.val} vals={flt.vals} onChange={(v) => onChange({ fid: flt.fid, op: flt.op, ...v })} />}
    {onRemove ? <button type="button" className="btn ghost sm icon-only" onClick={onRemove} aria-label={BT.delCond} title={BT.delCond}><Icon name="x" /></button> : null}
  </div>;
}
/** 「满足所有 / 任一条件」，只有一个条件时不用出现 */
export function AnyAll({ any, onChange }: { any: boolean; onChange: (any: boolean) => void }) {
  return <div className="row nowrap bs-any">{WT.match}<PickOne items={[{ id: 'all', label: WT.all }, { id: 'any', label: WT.any }]} value={any ? 'any' : 'all'} placeholder="" width={110} onChange={(v) => onChange(v === 'any')} />{WT.condsTail}</div>;
}

/** 筛选条：一行一个条件，「添加条件」加一行 */
export function FilterBar({ c, users, filters, any, onChange }: { c: M.Content; users: M.UserMap; filters: M.Filter[]; any: boolean; onChange: (p: Pick<M.View, 'filters' | 'any'>) => void }) {
  const blank: M.Filter = { fid: '', op: 'has', val: '' }, rows = filters.length ? filters : [blank];
  const put = (list: M.Filter[]) => onChange({ filters: list, any: any && list.length > 1 ? true : undefined });
  return <div className="bs-filter" role="search">
    {rows.length > 1 ? <AnyAll any={any} onChange={(v) => onChange({ filters: rows, any: v || undefined })} /> : null}
    {rows.map((flt, i) => <CondRow key={i} c={c} users={users} flt={flt} lead={i === 0 ? <Icon name="filter" /> : <span className="bs-and">{any ? WT.or : BT.and}</span>} onChange={(next) => put(rows.map((r, j) => (j === i ? next : r)))} onRemove={filters.length ? () => put(rows.filter((_, j) => j !== i)) : undefined} />)}
    <div className="row bs-frow">
      <button type="button" className="btn ghost sm" onClick={() => put([...rows, blank])}><Icon name="plus" />{BT.addCond}</button>
      <button type="button" className="btn ghost sm" onClick={() => put([])}>{BT.clearFilter}</button>
    </div>
  </div>;
}

type At = { x: number; y: number };
/** 排序、分组共用：一行一级（字段 + 升降序），从上到下是先后 */
export function LevelsPanel({ title, hint, fields, levels, max, at, onChange, onClose }: { title: string; hint: string; fields: M.Field[]; levels: M.Sort[]; max: number; at: At; onChange: (l: M.Sort[]) => void; onClose: () => void }) {
  const set = (i: number, p: Partial<M.Sort>) => onChange(levels.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const free = (i: number) => fields.filter((f) => f.id === levels[i]?.fid || !levels.some((x) => x.fid === f.id));
  const move = (i: number) => onChange(levels.map((x, j) => (j === i - 1 ? levels[i] : j === i ? levels[i - 1] : x)));
  return <Popover at={at} onClose={onClose} width={380} className="bs-panel">
    <div className="bs-panel-h"><b>{title}</b>{levels.length ? <button type="button" className="btn ghost sm" onClick={() => onChange([])}>{BT.clearFilter}</button> : null}</div>
    {levels.map((x, i) => <div key={x.fid} className="row nowrap bs-level">
      <FieldPick fields={free(i)} value={x.fid} placeholder={WT.pickField} onChange={(fid) => set(i, { fid })} />
      <div className="bs-seg" role="group">{(['asc', 'desc'] as const).map((d) => <button type="button" key={d} aria-pressed={x.dir === d} className={x.dir === d ? 'on' : undefined} onClick={() => set(i, { dir: d })}>{d === 'asc' ? WT.asc : WT.desc}</button>)}</div>
      <button type="button" className="btn ghost sm icon-only" disabled={i === 0} onClick={() => move(i)} aria-label={WT.moveUp} title={WT.moveUp}><Icon name="up" /></button>
      <button type="button" className="btn ghost sm icon-only" onClick={() => onChange(levels.filter((_, j) => j !== i))} aria-label={BT.remove} title={BT.remove}><Icon name="x" /></button>
    </div>)}
    {levels.length < max && free(-1).length ? <FieldPick className="add" fields={free(-1)} value="" placeholder={levels.length ? WT.addLevel : WT.pickField} onChange={(fid) => onChange([...levels, { fid, dir: 'asc' }])} /> : null}
    <p className="fine">{hint}</p>
  </Popover>;
}

/** 填色：一条规矩一行（颜色、条件、整行还是只这个格子） */
export function FillPanel({ c, users, fills, at, onChange, onClose }: { c: M.Content; users: M.UserMap; fills: M.Fill[]; at: At; onChange: (l: M.Fill[]) => void; onClose: () => void }) {
  const set = (i: number, p: Partial<M.Fill>) => onChange(fills.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return <Popover at={at} onClose={onClose} width={560} className="bs-panel">
    <div className="bs-panel-h"><b>{WT.fill}</b>{fills.length ? <button type="button" className="btn ghost sm" onClick={() => onChange([])}>{BT.clearFilter}</button> : null}</div>
    {fills.map((x, i) => <div key={i} className="bs-fillr">
      <CondRow c={c} users={users} flt={x.when} onChange={(when) => set(i, { when })} onRemove={() => onChange(fills.filter((_, j) => j !== i))} />
      <div className="row nowrap">{M.COLORS.map((k) => <button type="button" key={k} className={cx('bs-dot', 'c-' + k, x.color === k && 'on')} aria-pressed={x.color === k} aria-label={WT.colors[k as keyof typeof WT.colors]} title={WT.colors[k as keyof typeof WT.colors]} onClick={() => set(i, { color: k })}>{x.color === k ? <Icon name="check" /> : null}</button>)}<span className="spacer" />
        <div className="bs-seg" role="group">{(['row', 'cell'] as const).map((d) => <button type="button" key={d} aria-pressed={x.to === d} className={x.to === d ? 'on' : undefined} onClick={() => set(i, { to: d })}>{d === 'row' ? WT.fillRow : WT.fillCell}</button>)}</div></div>
    </div>)}
    {fills.length < M.MAX_FILLS ? <button type="button" className="btn ghost sm bs-opt-add" onClick={() => onChange([...fills, { when: { fid: '', op: 'eq', val: '' }, color: M.COLORS[(fills.length + 6) % M.COLORS.length], to: 'row' }])}><Icon name="plus" />{BT.addCond}</button> : null}
    <p className="fine">{WT.fillHint}</p>
  </Popover>;
}
