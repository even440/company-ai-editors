/**
 * 流程字段的界面（照 Lark，用户 2026-12-15：「补充优化，尤其是流程」）：
 * - StageChain：一排箭头形的节点，走过的打勾、正在的用节点的颜色、没到的是灰的；
 * - StageCell：表格格子、卡片里的样子，一整块颜色加状态点；
 * - StageFlow：记录右侧面板「流程」页的一个流程——现在到哪了、谁来完成、要填什么（就在这里填）、「完成节点」、终止、走过的节点；
 * - StageDesign：字段设置里的节点编辑，点哪个节点改哪个。
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Field as FieldRow, Icon, Toggle, cx } from '../shell/ui';
import { listSep } from '../shell/i18n';
import { BaseCtx, CellView, FieldInput, MenuItem, Popover } from './cells';
import { BT } from './i18n';
import { WT } from './i18n-wf';
import { COLORS, FT, fld, hasFlow, imgsOf, isAuto, isEmpty, optColor, stageAllowed, stageMissing, stageNext, stageState, userName, val,
  type Content, type Field, type FileVal, type FilterOp, type Rec, type StageCfg, type UserMap } from './model';
import { PickMany } from './cells';

const ST_ICON = { done: 'check', now: 'dots', todo: null, stop: 'x' } as const;

/** 一排箭头。onPick 给了才能点；sel 是现在看着的那个（字段设置里用，和「现在走到哪」不是一回事） */
export function StageChain({ f, v, onPick, sel, tail, small }: { f: Field; v?: unknown; onPick?: (name: string, i: number, el: HTMLElement) => void; sel?: number; tail?: ReactNode; small?: boolean }) {
  const opts = f.opts ?? [], box = useRef<HTMLDivElement>(null);
  // 节点多、放不下时，把正在的（在看的）那个滚进来
  useEffect(() => { const el = box.current, on = el?.querySelector<HTMLElement>('.bs-node.sel, .bs-node.now, .bs-node.stop'); if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2; }, [v, sel, opts.length]);
  if (!opts.length && !tail) return <span className="muted">{WT.stNotStarted}</span>;
  return <div ref={box} className={cx('bs-chain', small && 'small')} role="group">
    {opts.map((o, i) => { const st = stageState(f, v, i), icon = ST_ICON[st], look = cx('bs-node', st, (st === 'now' || sel !== undefined) && 'c-' + o[1], sel === i && 'sel'), tip = `${o[0]} · ${{ done: WT.stDone, now: WT.stNow, todo: WT.stTodo, stop: WT.stStop }[st]}`;
      const body = <>{icon && sel === undefined ? <Icon name={icon} /> : null}<span>{o[0]}</span></>;
      return onPick ? <button type="button" key={o[0] + i} className={look} title={sel === undefined ? tip : o[0]} aria-pressed={sel === undefined ? st === 'now' : sel === i} onClick={(e) => onPick(o[0], i, e.currentTarget)}>{body}</button> : <span key={o[0] + i} className={look} title={tip}>{body}</span>; })}
    {tail}
  </div>;
}

/** 格子里：一整块颜色（节点的颜色）、前面一个状态点、后面第几步 */
export function StageCell({ f, v }: { f: Field; v: unknown }) {
  const n = f.opts?.length ?? 0, i = (f.opts ?? []).findIndex((o) => o[0] === v), st = i < 0 ? 'todo' : stageState(f, v, i);
  return <span className={cx('bs-stg', 'c-' + optColor(f, v))} title={i >= 0 ? BT.stepOf(i + 1, n) : undefined}><i className={'bs-stdot ' + st}>{st === 'done' ? <Icon name="check" /> : st === 'stop' ? <Icon name="x" /> : null}</i><b>{String(v)}</b>{i >= 0 ? <em>{i + 1}/{n}</em> : null}</span>;
}

interface FlowProps { c: Content; f: Field; r: Rec; users: UserMap; ro: boolean; onSet: (rid: string, fid: string, v: unknown) => void; onAddImgs: (rid: string, fid: string, files: FileVal[]) => void; onDelImg: (rid: string, fid: string, id: string) => void }
/** 一个流程现在的样子和能做的事。过不过由编辑器主体按流转条件判断（setVal），这里只是提前说清楚还差什么 */
export function StageFlow({ c, f, r, users, ro, onSet, onAddImgs, onDelImg }: FlowProps) {
  const { me } = useContext(BaseCtx);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null), [look, setLook] = useState<{ name: string; x: number; y: number } | null>(null);
  const opts = f.opts ?? [], v = r.v[f.id], cur = String(v ?? ''), at = opts.findIndex((o) => o[0] === cur), steps = f.flow?.steps ?? {}, cfg = steps[cur];
  const next = at >= 0 ? stageNext(f, cur) : opts[0]?.[0] ?? null, missing = at >= 0 ? stageMissing(c, f, cur, r, users) : [];
  const allowed = stageAllowed(f, r, me), whoNames = (cfg?.who ?? []).map((id) => fld(c, id)).filter((x): x is Field => !!x);
  const need = (cfg?.need ?? []).map((x) => x.fid), todo = [...new Set([...need, ...(cfg?.show ?? [])])].map((id) => fld(c, id)).filter((x): x is Field => !!x && x.id !== f.id);
  const past = at > 0 ? opts.slice(0, at).filter((o) => steps[o[0]]?.end !== 'stop') : [], aborts = opts.filter((o) => steps[o[0]]?.end === 'stop' && o[0] !== cur);
  const put = (x: string) => { setMenu(null); setLook(null); onSet(r.id, f.id, x); };
  const st = at < 0 ? 'todo' : cfg?.end === 'stop' ? 'stop' : cfg?.end === 'done' || !next ? 'done' : 'now';
  const row = (g: Field, must: boolean) => <FieldRow key={g.id} label={<><Icon name={FT[g.type][0]} /> {g.name}{must ? <span className="bs-must" aria-hidden="true">*</span> : null}</>} htmlFor={`bn-${f.id}-${g.id}`}>
    <FieldInput id={`bn-${f.id}-${g.id}`} f={g} v={val(g, r)} users={users} disabled={ro || isAuto(g.type)} onChange={(x) => onSet(r.id, g.id, x)} imgs={g.type === 'text' ? { files: imgsOf(g, r), add: (x) => onAddImgs(r.id, g.id, x), del: (id) => onDelImg(r.id, g.id, id) } : undefined} /></FieldRow>;
  return <section className="bs-flow">
    <div className="row nowrap bs-flow-h"><Icon name={FT.stage[0]} /><b>{f.name}</b><span className="spacer" />
      {(['done', 'now', 'todo', 'stop'] as const).map((k) => (k === 'stop' && !opts.some((o) => steps[o[0]]?.end === 'stop') ? null : <span key={k} className="bs-legend"><i className={'bs-stdot ' + k} />{{ done: WT.stDone, now: WT.stNow, todo: WT.stTodo, stop: WT.stStop }[k]}</span>))}</div>
    {/* 点节点：走过的能回去、没到的看得见它要什么；没设规矩的流程直接点到哪算哪 */}
    <StageChain f={f} v={v} onPick={ro ? undefined : (name, _i, el) => { if (!hasFlow(f)) { if (name !== cur) put(name); return; } if (name === cur) return; const b = el.getBoundingClientRect(); setLook({ name, x: b.left, y: b.bottom + 4 }); }} />
    <div className={cx('bs-now', st)}>
      <div className="row nowrap bs-now-h">{at < 0 ? <b>{WT.stNotStarted}</b> : <><span className={cx('chip', 'c-' + optColor(f, cur))}>{cur}</span><span className="muted">{st === 'done' ? WT.stOver : st === 'stop' ? WT.stAborted : WT.stNow}</span></>}<span className="spacer" />
        {ro || at < 0 ? null : <button type="button" className="btn ghost sm icon-only" aria-label={WT.stMore} title={WT.stMore} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ x: b.right - 220, y: b.bottom + 2 }); }}><Icon name="dots" /></button>}</div>
      {st === 'now' && whoNames.length ? <div className="row bs-who"><Icon name="ft-user" /><span className="muted">{WT.stWho}</span>{whoNames.map((g) => <span key={g.id} className="row nowrap">{isEmpty(val(g, r)) ? <span className="chip c-gray">{g.name}{WT.none}</span> : <CellView f={g} v={val(g, r)} users={users} />}</span>)}</div> : null}
      {todo.length && st !== 'stop' ? <div className="bs-rec">{todo.map((g) => row(g, need.includes(g.id)))}</div> : st === 'now' && hasFlow(f) ? <p className="fine">{WT.stNothing}</p> : null}
      {ro || !next || st === 'stop' || st === 'done' ? null : <div className="row bs-now-f">
        <button type="button" className="btn primary" disabled={missing.length > 0 || !allowed} onClick={() => put(next)}><Icon name={at < 0 ? 'wf-run' : 'check'} />{at < 0 ? WT.stStart : WT.stFinish}</button>
        <span className={cx('fine', (missing.length > 0 || !allowed) && 'bs-lack')}>{!allowed ? whoNames.every((g) => isEmpty(val(g, r))) ? WT.blockWhoNone(cur, whoNames.map((g) => g.name).join(listSep)) : WT.blockWho(cur, whoNames.map((g) => g.name).join(listSep)) : missing.length ? WT.stLack(missing.join(listSep)) : at < 0 ? '' : WT.stTo(next)}</span></div>}
    </div>
    {past.length ? <details className="bs-past"><summary>{WT.stPast(past.length)}</summary>{past.slice().reverse().map((o) => { const list = [...new Set([...(steps[o[0]]?.need ?? []).map((x) => x.fid), ...(steps[o[0]]?.show ?? [])])].map((id) => fld(c, id)).filter((x): x is Field => !!x);
      return <div key={o[0]} className="bs-past-i"><div className="row nowrap"><i className="bs-stdot done"><Icon name="check" /></i><b>{o[0]}</b><span className="spacer" />{ro ? null : <button type="button" className="btn ghost sm" onClick={() => put(o[0])}>{WT.stBack}</button>}</div>
        {list.map((g) => <div key={g.id} className="row nowrap bs-past-v"><span className="muted">{g.name}</span><span className="bs-cv">{isEmpty(val(g, r)) && !imgsOf(g, r).length ? '—' : <CellView f={g} v={val(g, r)} users={users} />}</span></div>)}</div>; })}</details> : null}
    {menu ? <Popover at={menu} onClose={() => setMenu(null)} width={220}>
      {aborts.map((o) => <MenuItem key={o[0]} icon="x" crit label={WT.stAbort(o[0])} onClick={() => put(o[0])} />)}
      <MenuItem icon="undo" label={WT.stReset} onClick={() => put('')} />
    </Popover> : null}
    {look ? <Popover at={look} onClose={() => setLook(null)} width={260} className="bs-look">
      <div className="row nowrap"><span className={cx('chip', 'c-' + optColor(f, look.name))}>{look.name}</span></div>
      <NodeBrief c={c} cfg={steps[look.name]} r={r} users={users} />
      {/* 没到的节点要一步一步走过去；strict 没开时可以直接跳，过不过由流转条件定 */}
      <MenuItem icon={opts.findIndex((o) => o[0] === look.name) < at ? 'undo' : 'arrow'} label={opts.findIndex((o) => o[0] === look.name) < at ? WT.stBack : steps[look.name]?.end === 'stop' ? WT.stAbort(look.name) : BT.nextStage(look.name)} onClick={() => put(look.name)} />
    </Popover> : null}
  </section>;
}
/** 一个节点的要求，写成几行字 */
function NodeBrief({ c, cfg, r, users }: { c: Content; cfg?: StageCfg; r: Rec; users: UserMap }) {
  const names = (ids: string[] | undefined) => (ids ?? []).map((id) => fld(c, id)).filter((x): x is Field => !!x);
  const who = names(cfg?.who), need = names(cfg?.need?.map((x) => x.fid)), show = names(cfg?.show);
  return <div className="fine bs-brief">
    <div>{WT.stWho}{': '}{who.length ? who.map((g) => `${g.name}${val(g, r) ? `（${userName(users, val(g, r))}）` : ''}`).join(listSep) : WT.stAnyone}</div>
    {need.length ? <div>{WT.stFill}{': '}{need.map((g) => g.name).join(listSep)}</div> : null}
    {show.length ? <div>{WT.stShow}{': '}{show.map((g) => g.name).join(listSep)}</div> : null}
  </div>;
}

/** 字段设置里一个节点：key 只给界面认，改了名设置还在 */
export interface NodeRow { key: number; name: string; color: string; cfg: StageCfg }
let seq = 0;
export const nodeRow = (name: string, color: string, cfg: StageCfg = {}): NodeRow => ({ key: ++seq, name, color, cfg });
/** 新建流程字段时先给三个节点，改改名字就能用 */
export const defaultNodes = (): NodeRow[] => [nodeRow(WT.stDefault[0], 'gray'), nodeRow(WT.stDefault[1], 'blue'), nodeRow(WT.stDefault[2], 'green', { end: 'done' })];

/** 节点编辑：上面一排箭头，点哪个在下面改哪个；最后一个「+」加节点 */
export function StageDesign({ rows, fields, first, strict, onChange, onRules }: { rows: NodeRow[]; fields: Field[]; first: boolean; strict: boolean; onChange: (r: NodeRow[]) => void; onRules: (p: { first?: boolean; strict?: boolean }) => void }) {
  const [at, setAt] = useState(0), i = Math.min(at, rows.length - 1), cur = rows[i], name = useRef<HTMLInputElement>(null);
  const set = (p: Partial<NodeRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r))), setCfg = (p: Partial<StageCfg>) => set({ cfg: { ...cur.cfg, ...p } });
  const add = () => { const taken = rows.map((r) => r.name); let n = WT.stNewNode; for (let k = 2; taken.includes(n); k++) n = `${WT.stNewNode} ${k}`; onChange([...rows.slice(0, i + 1), nodeRow(n, COLORS[rows.length % COLORS.length]), ...rows.slice(i + 1)]); setAt(i + 1); requestAnimationFrame(() => name.current?.select()); };
  const move = (d: number) => { const list = rows.slice(); [list[i], list[i + d]] = [list[i + d], list[i]]; onChange(list); setAt(i + d); };
  const people = fields.filter((g) => g.type === 'user').map((g) => ({ id: g.id, label: g.name, icon: FT[g.type][0] })), can = fields.filter((g) => !isAuto(g.type)).map((g) => ({ id: g.id, label: g.name, icon: FT[g.type][0] }));
  const must = (cur?.cfg.need ?? []).filter((x) => x.op === 'nempty'), other = (cur?.cfg.need ?? []).filter((x) => x.op !== 'nempty');
  return <div className="bs-design">
    <p className="fine">{WT.stNodesHint}</p>
    <StageChain f={{ id: '', name: '', type: 'stage', opts: rows.map((r) => [r.name || WT.stNewNode, r.color]) }} sel={i} onPick={(_n, j) => setAt(j)} tail={<button type="button" className="btn ghost sm icon-only bs-node-add" onClick={add} aria-label={WT.stAddNode} title={WT.stAddNode}><Icon name="plus" /></button>} />
    {cur ? <div className="bs-stagec">
      <div className="row nowrap"><b>{i + 1}.</b><input ref={name} className="input" aria-label={WT.stNodeName} value={cur.name} placeholder={WT.stNodeName} onChange={(e) => set({ name: e.target.value })} />
        <button type="button" className="btn ghost sm icon-only" disabled={i === 0} onClick={() => move(-1)} aria-label={WT.stMoveL} title={WT.stMoveL}><Icon name="left" /></button>
        <button type="button" className="btn ghost sm icon-only" disabled={i === rows.length - 1} onClick={() => move(1)} aria-label={WT.stMoveR} title={WT.stMoveR}><Icon name="chevron" /></button>
        <button type="button" className="btn ghost sm icon-only" disabled={rows.length < 2} onClick={() => { onChange(rows.filter((_, j) => j !== i)); setAt(Math.max(0, i - 1)); }} aria-label={WT.stDelNode} title={WT.stDelNode}><Icon name="trash" /></button></div>
      <Dots value={cur.color} onChange={(color) => set({ color })} />
      <label className="fine">{WT.stKind}</label>
      <div className="bs-seg wrap" role="group">{([['', WT.kindGo], ['done', WT.kindDone], ['stop', WT.kindStop]] as const).map(([k, l]) => <button type="button" key={k} aria-pressed={(cur.cfg.end ?? '') === k} className={(cur.cfg.end ?? '') === k ? 'on' : undefined} onClick={() => setCfg({ end: k || undefined })}>{l}</button>)}</div>
      {cur.cfg.end ? null : <>
        <label className="fine">{WT.stWho}</label><PickMany items={people} value={cur.cfg.who ?? []} placeholder={people.length ? WT.stWhoPick : WT.stAnyone} disabled={!people.length} onChange={(v) => setCfg({ who: v.length ? v : undefined })} />
        <label className="fine">{WT.stFill}{other.length ? `（${BT.stageOther(other.length)}）` : ''}</label>
        {/* 「必填」就是「不为空」的流转条件；导入来的别的条件（等于某个值这类）原样留着 */}
        <PickMany items={can} value={must.map((x) => x.fid)} placeholder={WT.stNeedPick} onChange={(v) => setCfg({ need: [...v.map((fid) => ({ fid, op: 'nempty' as FilterOp, val: '' })), ...other] })} />
      </>}
      <label className="fine">{WT.stShow}</label><PickMany items={can} value={cur.cfg.show ?? []} placeholder={WT.stShowPick} onChange={(v) => setCfg({ show: v })} />
    </div> : null}
    <div className="bs-rules"><Toggle checked={first} onChange={(v) => onRules({ first: v })} label={BT.flowFirst} /><Toggle checked={strict} onChange={(v) => onRules({ strict: v })} label={BT.flowStrict} /></div>
  </div>;
}

/** 一排颜色圆点 */
export function Dots({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return <div className="row nowrap bs-dots" role="group">{COLORS.map((k) => <button type="button" key={k} className={cx('bs-dot', 'c-' + k, value === k && 'on')} aria-pressed={value === k} aria-label={WT.colors[k as keyof typeof WT.colors]} title={WT.colors[k as keyof typeof WT.colors]} onClick={() => onChange(k)}>{value === k ? <Icon name="check" /> : null}</button>)}</div>;
}
