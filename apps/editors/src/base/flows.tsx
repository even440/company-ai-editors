/**
 * 「工作流」那一页（照 Lark 多维表格的工作流，用户 2026-12-15：「补充优化，尤其是流程」）：
 * 名单 → 点开一条是画布：上面触发、往下一步一步的卡片，分支左右排开；右边设置选中的那张卡片，或者看运行日志。
 * 定义的样子和规矩在 wf.ts；存在宿主那边、由宿主的服务器跑（为什么见 wf.ts 开头），这里只编辑。
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { EditorClient, FlowRow, FlowRun } from '@cai/bridge';
import { Confirm, Icon, Modal, Toggle, cx, toast } from '../shell/ui';
import { listSep } from '../shell/i18n';
import type { Table } from './book';
import { BaseCtx, FieldInput, MenuItem, PickMany, Popover } from './cells';
import { ValueInput, opsFor } from './conds';
import { WT } from './i18n-wf';
import { FT, fmtStamp, isUserType, opNoVal, titleOf, today, type Field, type FilterOp } from './model';
import { UsersPick } from './modals';
import { FieldPick, PickList, PickOne, TablePick, fieldItem, type PickItem } from './pickers';
import { RefPick, RefText, refFits, refItems } from './reftext';
import * as W from './wf';

type Tables = Table[];
const look = (icon: string, tint: string, size?: string) => <span className={cx('itile', 'c-' + tint, size)} aria-hidden="true"><Icon name={icon} /></span>;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (iso: string) => fmtStamp(Date.parse(iso));
const tplText = WT.tplText;

/** 一句话说清楚这条工作流的触发条件 */
function trigSummary(t: W.Trigger | null, tables: Tables): string {
  if (!t) return WT.problem.trigger;
  if (t.on === 'cron') return WT.sum.cron(WT.repeat[t.repeat], t.repeat === 'once' ? `${t.first} ${t.at}` : t.at);
  const tb = tables.find((x) => x.id === t.table), f = (id: string) => tb?.fields.find((x) => x.id === id)?.name ?? WT.refGone; if (!tb) return WT.problem.table;
  if (t.on === 'date') return WT.sum.date(f(t.fid), t.days, t.at);
  if (t.on === 'change') return WT.sum.cols(tb.name, t.fields.length ? t.fields.map(f).join(listSep) : WT.fWatchAll);
  return WT.sum.in(tb.name) + ('conds' in t && t.conds?.list.length ? ' · ' + WT.sum.conds(t.conds.list.length) : '');
}
function stepSummary(s: W.Step, tables: Tables, nameOf: (id: string) => string): string {
  const tb = (id: string) => tables.find((x) => x.id === id)?.name ?? '';
  switch (s.do) {
    case 'if': return WT.sum.conds(s.conds.list.length);
    case 'loop': return s.from ? nameOf(s.from) : '';
    case 'find': return WT.sum.in(tb(s.table)) + (s.conds.list.length ? ' · ' + WT.sum.conds(s.conds.list.length) : '');
    case 'add': return `${WT.sum.in(tb(s.table))} · ${WT.sum.sets(s.set.length)}`;
    case 'set': return `${nameOf(s.target)} · ${WT.sum.sets(s.set.length)}`;
    case 'msg': return WT.sum.to(s.users.length + s.groups.length + s.refs.length);
    case 'http': return s.url.replace(/^https?:\/\//, '').split(/[/?]/)[0];
  }
}

export interface FlowsProps { flows: FlowRow[] | null; reload: () => Promise<void>; client: EditorClient; flush: () => Promise<unknown>; ro: boolean; guard: RefObject<((go: () => void) => void) | null>; onMakeButton: (flow: string, name: string, table: string) => void }
interface Draft { id: string | null; name: string; enabled: boolean; def: W.WfDef; by: string }

export function FlowsView({ flows, reload, client, flush, ro, guard, onMakeButton }: FlowsProps) {
  const { book } = useContext(BaseCtx), tables = book.tables;
  const [draft, setDraft] = useState<Draft | null>(null), [dirty, setDirty] = useState(false), [ask, setAsk] = useState<(() => void) | null>(null);
  const [err, setErr] = useState<string | null>(null), [pickTpl, setPickTpl] = useState(false), [del, setDel] = useState<FlowRow | null>(null), [menu, setMenu] = useState<{ w: FlowRow; x: number; y: number } | null>(null);
  const load = useCallback(() => reload().then(() => setErr(null)).catch((e) => setErr(errText(e))), [reload]);
  useEffect(() => { void load(); }, [load]);
  const leave = (go: () => void) => { if (dirty) setAsk(() => go); else go(); };
  const leaveRef = useRef(leave); leaveRef.current = leave;
  useEffect(() => { guard.current = (go) => leaveRef.current(go); return () => { guard.current = null; }; }, [guard]);
  const open = (w: FlowRow) => { setDirty(false); setDraft({ id: w.id, name: w.name, enabled: w.enabled, def: W.normalizeDef(w.def), by: w.by }); };
  const start = (k: W.Template) => { const t = tables[0]; setPickTpl(false); setDirty(k !== 'blank'); setDraft({ id: null, name: k === 'blank' ? WT.wfUntitled : WT.tpl[k], enabled: false, def: W.fromTemplate(k, t, today(), tplText), by: '' }); };
  const toggle = async (w: FlowRow, on: boolean) => {
    const bad = on ? W.problems(W.normalizeDef(w.def), tables) : null;
    // 没设完的开不了：直接打开让人补
    if (bad?.size) { toast(WT.problem[[...bad.values()][0]]); open(w); return; }
    try { await client.saveFlow(w.id, { enabled: on }); await reload(); toast(on ? WT.wfEnabled : WT.wfDisabled); } catch (e) { toast(WT.wfSaveFail + errText(e)); }
  };
  const save = async (on: boolean): Promise<string | null> => {
    if (!draft) return null;
    const body = { name: draft.name.trim() || WT.wfUntitled, def: draft.def, enabled: on };
    try {
      // 表刚改过、还没存下去的话，服务器按旧的表验不过新字段：先存
      await flush();
      const w = draft.id ? await client.saveFlow(draft.id, body) : await client.addFlow(body);
      setDraft({ id: w.id, name: w.name, enabled: w.enabled, def: W.normalizeDef(w.def), by: w.by }); setDirty(false); await reload(); toast(on && !draft.enabled ? WT.wfEnabled : WT.wfSaved); return w.id;
    } catch (e) { toast(WT.wfSaveFail + errText(e)); return null; }
  };
  const TPLS: [W.Template, string, string][] = [['newMsg', 'wf-add', 'purple'], ['stageMsg', 'ft-stage', 'blue'], ['dueMsg', 'wf-time', 'orange'], ['weekly', 'wf-cron', 'teal'], ['onDone', 'ft-date', 'green'], ['blank', 'plus', 'gray']];
  const tpls = <div className="wf-tpls">{TPLS.map(([k, icon, tint]) => <button type="button" key={k} onClick={() => start(k)}>{look(icon, tint)}<span>{WT.tpl[k]}</span></button>)}</div>;

  const body = flows === null ? <div className="wf-none">{look('wf', 'gray', 'lg')}<b>{WT.wfNoHost}</b></div>
    : draft ? <FlowEditor key={draft.id ?? 'new'} draft={draft} dirty={dirty} tables={tables} client={client} ro={ro} onChange={(d) => { setDraft(d); setDirty(true); }} onSave={save} onBack={() => leave(() => { setDraft(null); setDirty(false); })} onRan={() => void load()} onMakeButton={onMakeButton} />
      : <div className="wf-list">
        <div className="wf-top"><div><h2>{WT.wf}</h2><p className="muted">{WT.wfSub}</p></div><span className="spacer" />{ro || !flows.length ? null : <button type="button" className="btn primary" onClick={() => setPickTpl(true)}><Icon name="plus" />{WT.wfNew}</button>}</div>
        {err ? <div className="note warn">{WT.wfLoadFail}{err} <button type="button" className="btn ghost sm" onClick={() => void load()}>{WT.wfRefresh}</button></div> : null}
        {flows.length ? flows.map((w) => { const def = W.normalizeDef(w.def), t = def.trigger, icons: [string, string][] = [t ? W.WF_LOOK[t.on] : ['wf', 'gray'], ...def.steps.slice(0, 4).map((s) => W.stepLook(s.do))];
          return <div key={w.id} className="wf-row">
            <button type="button" className="wf-row-b" onClick={() => open(w)}><span className="wf-mini">{icons.map(([i, c], k) => <span key={k}>{k ? <Icon name="chevron" /> : null}{look(i, c, 'sm')}</span>)}{def.steps.length > 4 ? <em>+{def.steps.length - 4}</em> : null}</span>
              <span className="wf-row-t"><b>{w.name}</b><span className="muted">{t ? `${WT.trig[t.on]} · ${trigSummary(t, tables)}` : WT.problem.trigger}</span></span></button>
            <span className="muted fine wf-row-l">{w.last ? <><i className={'bs-stdot ' + (w.last.status === 'ok' ? 'done' : w.last.status === 'fail' ? 'stop' : 'todo')} />{WT.wfLast(when(w.last.at))}</> : WT.wfNever}</span>
            {ro ? <span className={cx('chip', w.enabled ? 'c-green' : 'c-gray')}>{w.enabled ? WT.wfOn : WT.wfOff}</span> : <><Toggle checked={w.enabled} onChange={(on) => void toggle(w, on)} label={w.enabled ? WT.wfOn : WT.wfOff} />
              <button type="button" className="btn ghost sm icon-only" aria-label={WT.stMore} title={WT.stMore} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ w, x: b.right - 180, y: b.bottom + 2 }); }}><Icon name="dots" /></button></>}
          </div>; })
          : err ? null : <div className="wf-none">{look('wf', 'purple', 'lg')}<b>{WT.wfEmpty}</b>{ro ? null : <><p className="muted">{WT.wfEmptySub}</p>{tpls}</>}</div>}
        {flows.length ? <p className="fine">{WT.limits}</p> : null}
      </div>;
  return <div className="wf-page">{body}
    {pickTpl ? <Modal title={WT.wfNew} onClose={() => setPickTpl(false)}><p className="muted">{WT.wfEmptySub}</p>{tpls}</Modal> : null}
    {menu ? <Popover at={menu} onClose={() => setMenu(null)} width={180}>
      <MenuItem icon="copy" label={WT.wfDup} onClick={() => { const { w } = menu; setMenu(null); client.addFlow({ name: WT.wfCopyOf(w.name), def: w.def }).then(() => reload()).catch((e) => toast(WT.wfSaveFail + errText(e))); }} />
      <MenuItem icon="trash" crit label={WT.wfDel} onClick={() => { setDel(menu.w); setMenu(null); }} /></Popover> : null}
    {del ? <Confirm title={WT.wfDel} text={WT.wfDelAsk(del.name)} ok={WT.del} danger onOk={() => { client.delFlow(del.id).then(() => reload()).catch((e) => toast(WT.wfSaveFail + errText(e))); }} onClose={() => setDel(null)} /> : null}
    {ask ? <Confirm title={WT.wfDirty} text={WT.wfLeave} ok={WT.wfDiscard} danger onOk={() => { setDirty(false); ask(); }} onClose={() => setAsk(null)} /> : null}
  </div>;
}

/* ---------- 画布 ---------- */
function FlowEditor({ draft, dirty, tables, client, ro, onChange, onSave, onBack, onRan, onMakeButton }: { draft: Draft; dirty: boolean; tables: Tables; client: EditorClient; ro: boolean; onChange: (d: Draft) => void; onSave: (on: boolean) => Promise<string | null>; onBack: () => void; onRan: () => void; onMakeButton: FlowsProps['onMakeButton'] }) {
  const { def } = draft;
  const [sel, setSel] = useState<string | null>(W.TRIG), [logs, setLogs] = useState(false), [tick, setTick] = useState(0), [test, setTest] = useState(false), [busy, setBusy] = useState(false);
  const [add, setAdd] = useState<{ at: string; i: number; x: number; y: number } | null>(null), [zoom, setZoom] = useState(1), [shown, setShown] = useState(!!draft.id);
  const canvas = useRef<HTMLDivElement>(null);
  const nums = useMemo(() => W.numbered(def), [def]), bad = useMemo(() => W.problems(def, tables), [def, tables]);
  const titles = useMemo(() => { const m = new Map<string, string>(); const walk = (l: W.Step[]) => { for (const s of l) { m.set(s.id, s.name || WT.step[s.do]); W.stepsOf(s).forEach(walk); } }; walk(def.steps); return m; }, [def]);
  const nameOf = useCallback((id: string) => (id === W.TRIG ? WT.trigShort : titles.has(id) ? `${nums.get(id)}. ${titles.get(id)}` : WT.refGone), [titles, nums]);
  const put = (d: W.WfDef) => onChange({ ...draft, def: d });
  const pickStep = (kind: W.StepDo, at: { at: string; i: number }) => {
    // 先插进去再看它前面有什么可引用，默认的「改哪条」「对哪一步」才选得对
    const probe = W.blankStep(kind, [], tables), withProbe = { ...def, steps: W.insertStep(def.steps, at.at, at.i, probe) }, s = { ...W.blankStep(kind, W.sourcesAt(withProbe, tables, probe.id), tables), id: probe.id } as W.Step;
    put({ ...def, steps: W.insertStep(def.steps, at.at, at.i, s) }); setSel(s.id); setLogs(false); setAdd(null);
  };
  const save = async (on: boolean) => {
    if (on && bad.size) { const [id, p] = [...bad.entries()][0]; setShown(true); setSel(id || W.TRIG); setLogs(false); toast(WT.problem[p]); return null; }
    setBusy(true); const id = await onSave(on); setBusy(false); return id;
  };
  const card = (id: string, icon: string, tint: string, title: string, sub: string, label: string) => { const p = bad.get(id); return <button type="button" className={cx('wf-card', sel === id && !logs && 'sel', shown && p && 'bad')} onClick={() => { setSel(id); setLogs(false); }}>
    {look(icon, tint)}<span><b>{title}</b><em>{p && (shown || sel !== id) ? WT.problem[p] : sub}</em></span><i title={label}>{nums.get(id)}</i></button>; };
  const plus = (at: string, i: number, end = false) => <div className={cx('wf-link', end && 'end')}>{ro ? null : <button type="button" aria-label={WT.wfAddStep} title={WT.wfAddStep} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setAdd({ at, i, x: b.left + b.width / 2 - 140, y: b.bottom + 4 }); }}><Icon name="plus" /></button>}</div>;
  const list = (l: W.Step[], at: string): ReactNode => <>{plus(at, 0, !l.length)}{l.map((s, i) => { const [icon, tint] = W.stepLook(s.do); return <div key={s.id} className="wf-step">{card(s.id, icon, tint, s.name || WT.step[s.do], stepSummary(s, tables, nameOf), WT.step[s.do])}
    {s.do === 'if' ? <div className="wf-split">{(['yes', 'no'] as const).map((k) => <div key={k} className="wf-br"><span className={cx('wf-tag', k)}>{k === 'yes' ? WT.wfYes : WT.wfNo}</span>{list(s[k], `${s.id}:${k}`)}</div>)}</div> : null}
    {s.do === 'loop' ? <div className="wf-loop"><span className="wf-tag each">{WT.wfEach}</span>{list(s.body, `${s.id}:body`)}</div> : null}
    {plus(at, i + 1, i === l.length - 1 && at !== '')}</div>; })}</>;
  // 按住空白处拖着看
  const pan = (e: React.PointerEvent<HTMLDivElement>) => { const el = canvas.current; if (!el || e.button !== 0 || (e.target as Element).closest('button')) return; const x = e.clientX, y = e.clientY, l = el.scrollLeft, t = el.scrollTop; el.setPointerCapture(e.pointerId); const mv = (ev: PointerEvent) => { el.scrollLeft = l - ev.clientX + x; el.scrollTop = t - ev.clientY + y; }, up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); }; el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); };
  // 分支多了比画布宽：一开始让中间那列居中
  useEffect(() => { const el = canvas.current; if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2; }, [zoom]);
  const t = def.trigger, [ti, tc] = t ? W.WF_LOOK[t.on] : ['wf', 'gray'], step = sel && sel !== W.TRIG ? W.findStep(def.steps, sel) : null;
  return <div className="wf-ed">
    <div className="wf-bar">
      <button type="button" className="btn ghost sm icon-only" onClick={onBack} aria-label={WT.wfBack} title={WT.wfBack}><Icon name="left" /></button>
      <input className="input wf-name" aria-label={WT.wfName} value={draft.name} disabled={ro} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
      <span className={cx('chip', draft.enabled ? 'c-green' : 'c-gray')}>{draft.enabled ? WT.wfOn : WT.wfOff}</span>{dirty ? <span className="fine muted wf-hide">{WT.wfDirty}</span> : draft.by ? <span className="fine muted wf-hide" title={WT.wfOwnerTip}>{WT.wfOwner(draft.by)}</span> : null}
      <span className="spacer" />
      {draft.id ? <button type="button" className={cx('btn ghost sm', logs && 'on')} onClick={() => setLogs((x) => !x)}><Icon name="wf-log" /><span className="lbl">{WT.wfLogs}</span></button> : null}
      {ro ? <span className="muted fine">{WT.wfRoTip}</span> : <>
        <button type="button" className="btn ghost sm" title={WT.wfTestHint} onClick={() => { if (!draft.id || dirty) { toast(WT.wfSaveFirst); return; } if (bad.size) { void save(true); return; } setTest(true); }}><Icon name="wf-run" /><span className="lbl">{WT.wfTest}</span></button>
        {draft.enabled ? <button type="button" className="btn sm" disabled={busy} onClick={() => void save(false).then((id) => { if (id) toast(WT.wfDisabled); })}>{WT.wfStop}</button> : <button type="button" className="btn sm" disabled={busy || (!dirty && !!draft.id)} onClick={() => void save(false)}>{WT.wfSave}</button>}
        <button type="button" className="btn primary sm" disabled={busy || (draft.enabled && !dirty)} onClick={() => void save(true)}>{draft.enabled ? WT.wfSave : WT.wfSaveOn}</button></>}
    </div>
    <div className="wf-main">
      <div ref={canvas} className="wf-canvas" onPointerDown={pan}><div className="wf-tree" style={{ zoom }}>
        {card(W.TRIG, ti, tc, t ? WT.trig[t.on] : WT.wfPickTrig, trigSummary(t, tables), WT.trigShort)}{list(def.steps, '')}<span className="wf-end">{WT.wfEnd}</span></div></div>
      <div className="wf-zoom"><button type="button" onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))} aria-label={WT.wfZoomOut} title={WT.wfZoomOut}>−</button><button type="button" onClick={() => setZoom(1)} title={WT.wfZoomFit}>{Math.round(zoom * 100)}%</button><button type="button" onClick={() => setZoom((z) => Math.min(1.5, z + 0.1))} aria-label={WT.wfZoomIn} title={WT.wfZoomIn}>+</button></div>
      {logs && draft.id ? <LogPanel key={tick} id={draft.id} client={client} titles={titles} onClose={() => setLogs(false)} />
        : sel ? <aside className="wf-panel" aria-label={WT.wfSetupHint}><fieldset disabled={ro}>
          {step ? <StepPanel key={step.id} s={step} def={def} tables={tables} nameOf={nameOf} shown={shown ? bad.get(step.id) : undefined} onChange={(x) => put({ ...def, steps: W.replaceStep(def.steps, x) })} onClose={() => setSel(null)} onDelete={() => { put({ ...def, steps: W.removeStep(def.steps, step.id) }); setSel(W.TRIG); }}
            onDup={() => { const copy = W.cloneStep(step); const find = (l: W.Step[], at: string): [string, number] | null => { const i = l.findIndex((x) => x.id === step.id); if (i >= 0) return [at, i + 1]; for (const x of l) { const hit = x.do === 'if' ? find(x.yes, x.id + ':yes') ?? find(x.no, x.id + ':no') : x.do === 'loop' ? find(x.body, x.id + ':body') : null; if (hit) return hit; } return null; }; const p = find(def.steps, ''); if (p) { put({ ...def, steps: W.insertStep(def.steps, p[0], p[1], copy) }); setSel(copy.id); } }} />
            : <TrigPanel t={t} id={draft.id} name={draft.name} tables={tables} shown={shown ? bad.get(W.TRIG) : undefined} onChange={(x) => put({ ...def, trigger: x })} onClose={() => setSel(null)} onMakeButton={onMakeButton} />}</fieldset></aside> : null}
    </div>
    {add ? <PickList at={add} width={280} items={W.STEP_GROUPS.flatMap(([g, l]) => l.map((k): PickItem => ({ id: k, label: WT.step[k], icon: W.stepLook(k)[0], tint: W.stepLook(k)[1], group: WT.stepGrp[g] })))} onPick={(k) => pickStep(k as W.StepDo, add)} onClose={() => setAdd(null)} /> : null}
    {test && draft.id ? <TestModal def={def} tables={tables} onClose={() => setTest(false)} onRun={async (rid) => { try { const r = await client.runFlow(draft.id!, { rid }); toast(r.status === 'fail' ? WT.flowFail + r.error : r.status === 'stop' ? WT.flowStop : WT.wfTestDone); } catch (e) { toast(WT.flowFail + errText(e)); } setTest(false); setLogs(true); setTick((x) => x + 1); onRan(); }} /> : null}
  </div>;
}

/** 试跑：先挑一条记录；说清楚会真的改、真的发 */
function TestModal({ def, tables, onRun, onClose }: { def: W.WfDef; tables: Tables; onRun: (rid?: string) => Promise<void>; onClose: () => void }) {
  const t = def.trigger, tb = t && t.on !== 'cron' ? tables.find((x) => x.id === t.table) : null;
  const [rid, setRid] = useState(tb?.records.at(-1)?.id ?? ''), [busy, setBusy] = useState(false);
  const items = useMemo(() => (tb ? tb.records.slice(-500).reverse().map((r) => ({ id: r.id, label: titleOf(tb, r) })) : []), [tb]);
  return <Modal title={WT.wfTest} onClose={onClose} footer={<button type="button" className="btn primary" disabled={busy || (!!tb && !rid)} onClick={() => { setBusy(true); void onRun(tb ? rid : undefined); }}>{busy ? <span className="spin" /> : <Icon name="wf-run" />}{WT.wfTestGo}</button>}>
    <div className="note warn">{WT.wfTestAsk}</div>
    {tb ? items.length ? <div className="field"><label className="field-l">{WT.wfTestPick}</label><PickOne className="wide" items={items} value={rid} placeholder={WT.wfTestPick} onChange={setRid} /></div> : <p className="muted">{WT.wfTestNoRec}</p> : null}
  </Modal>;
}

/* ---------- 运行日志 ---------- */
function LogPanel({ id, client, titles, onClose }: { id: string; client: EditorClient; titles: Map<string, string>; onClose: () => void }) {
  const [runs, setRuns] = useState<FlowRun[] | null>(null), [err, setErr] = useState(''), [only, setOnly] = useState<'' | FlowRun['status']>('');
  const load = useCallback(() => { client.flowRuns(id).then((r) => { setRuns(r.runs); setErr(''); }).catch((e) => setErr(errText(e))); }, [client, id]);
  useEffect(load, [load]);
  const shown = (runs ?? []).filter((r) => !only || r.status === only), dot = (s: FlowRun['status']) => <i className={'bs-stdot ' + (s === 'ok' ? 'done' : s === 'fail' ? 'stop' : 'todo')}>{s === 'ok' ? <Icon name="check" /> : s === 'fail' ? <Icon name="x" /> : null}</i>;
  return <aside className="wf-panel" aria-label={WT.wfLogs}>
    <div className="wf-ph"><b>{WT.wfLogs}</b><span className="spacer" /><button type="button" className="btn ghost sm icon-only" onClick={load} aria-label={WT.wfRefresh} title={WT.wfRefresh}><Icon name="wf-loop" /></button><button type="button" className="btn ghost sm icon-only" onClick={onClose} aria-label={WT.close} title={WT.close}><Icon name="x" /></button></div>
    <div className="bs-seg wrap" role="group">{(['', 'ok', 'fail', 'stop'] as const).map((k) => <button type="button" key={k} aria-pressed={only === k} className={only === k ? 'on' : undefined} onClick={() => setOnly(k)}>{k ? WT.wfStatus[k] : WT.wfLogAll}</button>)}</div>
    {err ? <div className="note warn">{err}</div> : runs === null ? <span className="spin" role="status" /> : shown.length ? shown.map((r) => <details key={r.id} className="wf-run"><summary>{dot(r.status)}<span><b>{WT.wfStatus[r.status]}</b><em>{when(r.at)} · {WT.wfMs(r.ms)}{r.title ? ` · ${r.title}` : ''}</em></span></summary>
      {r.error ? <p className="bs-lack fine">{r.error}</p> : null}
      {r.steps.map((s, i) => <div key={i} className="row nowrap wf-run-s">{dot(s.ok ? 'ok' : 'fail')}<span><b>{titles.get(s.id) ?? WT.refGone}</b>{s.note ? <em>{s.note}</em> : null}</span></div>)}</details>)
      : <div className="wf-none"><b>{WT.wfLogNone}</b><p className="muted">{WT.wfLogNoneSub}</p></div>}
  </aside>;
}

/* ---------- 右边的设置 ---------- */
function Head({ icon, tint, title, sub, onClose, children }: { icon: string; tint: string; title: string; sub: string; onClose: () => void; children?: ReactNode }) {
  return <><div className="wf-ph">{look(icon, tint)}<span className="wf-pt"><b>{title}</b><em>{sub}</em></span><span className="spacer" />{children}<button type="button" className="btn ghost sm icon-only" onClick={onClose} aria-label={WT.close} title={WT.close}><Icon name="x" /></button></div></>;
}
const L = ({ t, hint, children }: { t: string; hint?: string; children: ReactNode }) => <div className="field"><span className="field-l">{t}</span>{children}{hint ? <span className="field-h">{hint}</span> : null}</div>;

function TrigPanel({ t, id, name, tables, shown, onChange, onClose, onMakeButton }: { t: W.Trigger | null; id: string | null; name: string; tables: Tables; shown?: W.Problem; onChange: (t: W.Trigger) => void; onClose: () => void; onMakeButton: FlowsProps['onMakeButton'] }) {
  const [icon, tint] = t ? W.WF_LOOK[t.on] : ['wf', 'gray'], tb = t && t.on !== 'cron' ? tables.find((x) => x.id === t.table) : undefined;
  const items = W.TRIGGERS.map((k): PickItem => ({ id: k, label: WT.trig[k], icon: W.WF_LOOK[k][0], tint: W.WF_LOOK[k][1] }));
  const swap = (on: string) => { if (t?.on !== on) onChange(W.blankTrigger(on as W.TriggerOn, tb ?? tables[0], today())); };
  if (!t) return <><Head icon={icon} tint={tint} title={WT.wfPickTrig} sub={WT.wfWhen} onClose={onClose} /><div className="wf-trigs">{W.TRIGGERS.map((k) => <button type="button" key={k} onClick={() => swap(k)}>{look(W.WF_LOOK[k][0], 'purple')}<span><b>{WT.trig[k]}</b><em>{WT.trigSub[k]}</em></span></button>)}</div></>;
  const dates = (tb?.fields ?? []).filter((f) => f.type === 'date' || f.type === 'created' || f.type === 'updated'), side = t.on === 'date' ? (t.days < 0 ? 0 : t.days > 0 ? 2 : 1) : 1;
  const btns = t.on === 'button' && id ? (tb?.fields ?? []).filter((f) => f.type === 'button' && f.acts?.some((a) => a.do === 'flow' && a.flow === id)) : [];
  return <><Head icon={icon} tint={tint} title={WT.trig[t.on]} sub={WT.trigSub[t.on]} onClose={onClose} />
    {shown ? <div className="note warn">{WT.problem[shown]}</div> : null}
    <L t={WT.wfWhen}><PickOne className="wide" items={items} value={t.on} placeholder={WT.wfPickTrig} onChange={swap} /></L>
    {t.on === 'cron' ? <>
      <L t={WT.fRepeat}><PickOne className="wide" items={W.REPEATS.map((k) => ({ id: k, label: WT.repeat[k] }))} value={t.repeat} placeholder="" onChange={(v) => onChange({ ...t, repeat: v as W.Repeat })} /></L>
      <L t={WT.fFirst}><div className="row nowrap"><input type="date" className="input" aria-label={WT.fFirst} value={t.first} onChange={(e) => onChange({ ...t, first: e.target.value })} /><input type="time" className="input" aria-label={WT.fAt} value={t.at} onChange={(e) => { if (e.target.value) onChange({ ...t, at: e.target.value }); }} /></div></L>
    </> : <>
      {/* 换了表，字段、条件都对不上了，从头设 */}
      <L t={WT.fTable}><TablePick className="wide" tables={tables} value={t.table} placeholder={WT.problem.table} onChange={(v) => { const n = tables.find((x) => x.id === v); if (n && v !== t.table) onChange(W.blankTrigger(t.on, n, today())); }} /></L>
      {t.on === 'change' ? <L t={WT.fWatch}><PickMany items={(tb?.fields ?? []).filter((f) => f.type !== 'button').map(fieldItem)} value={t.fields} placeholder={WT.fWatchAll} onChange={(fields) => onChange({ ...t, fields })} /></L> : null}
      {t.on === 'date' ? <>
        <L t={WT.fDate}><FieldPick className="wide" fields={dates} value={t.fid} placeholder={WT.pickField} onChange={(fid) => onChange({ ...t, fid })} /></L>
        <L t={WT.fWhenDay} hint={WT.fTimeHint}><div className="row"><div className="bs-seg" role="group">{WT.fDay.map((l, i) => <button type="button" key={l} aria-pressed={side === i} className={side === i ? 'on' : undefined} onClick={() => onChange({ ...t, days: i === 1 ? 0 : (i === 0 ? -1 : 1) * (Math.abs(t.days) || 1) })}>{l}</button>)}</div>
          {side === 1 ? null : <><input type="number" min={1} max={365} className="input wf-n" aria-label={WT.fDays} value={Math.abs(t.days)} onChange={(e) => { const n = Math.max(1, Math.min(365, Math.round(Number(e.target.value)) || 1)); onChange({ ...t, days: side === 0 ? -n : n }); }} />{WT.fDays}</>}
          <input type="time" className="input wf-time" aria-label={WT.fAt} value={t.at} onChange={(e) => { if (e.target.value) onChange({ ...t, at: e.target.value }); }} /></div></L></> : null}
      {t.on === 'button' ? <><p className="fine">{WT.fButton}</p>{btns.length ? <p className="fine">{WT.fButtonHas(btns.map((f) => f.name).join(listSep))}</p> : id && tb ? <button type="button" className="btn sm" onClick={() => onMakeButton(id, name.trim() || WT.wfUntitled, tb.id)}><Icon name="ft-button" />{WT.fButtonMake}</button> : null}</>
        : tb ? <L t={t.on === 'match' ? WT.fCondsMust : WT.fConds} hint={t.on === 'match' ? WT.matchHint : undefined}><Conds v={t.conds ?? { list: [] }} fields={tb.fields} sources={[]} nameOf={() => ''} onChange={(conds) => onChange({ ...t, conds } as W.Trigger)} /></L> : null}
    </>}
  </>;
}

function StepPanel({ s, def, tables, nameOf, shown, onChange, onClose, onDelete, onDup }: { s: W.Step; def: W.WfDef; tables: Tables; nameOf: (id: string) => string; shown?: W.Problem; onChange: (s: W.Step) => void; onClose: () => void; onDelete: () => void; onDup: () => void }) {
  const { groups } = useContext(BaseCtx), [icon, tint] = W.stepLook(s.do);
  const sources = useMemo(() => W.sourcesAt(def, tables, s.id), [def, tables, s.id]), isTo = useCallback((x: { field: Field | null }) => !!x.field && (isUserType(x.field.type) || x.field.type === 'group'), []);
  const recName = (x: W.Source) => { const n = nameOf(x.id), st = W.findStep(def.steps, x.id); return x.id === W.TRIG ? WT.fTrigRec : x.many ? WT.fAllFound(n) : st?.do === 'add' ? WT.fAdded(n) : WT.fCurrent(n); };
  const recs = sources.filter((x) => x.table).map((x): PickItem => ({ id: x.id, label: recName(x), hint: x.table!.name, icon: x.id === W.TRIG ? 'wf' : W.stepLook(W.findStep(def.steps, x.id)!.do)[0] }));
  const tb = 'table' in s ? tables.find((x) => x.id === s.table) : s.do === 'set' ? sources.find((x) => x.id === s.target)?.table : undefined, full = tables.find((x) => x.id === tb?.id);
  return <><Head icon={icon} tint={tint} title={WT.step[s.do]} sub={WT.stepSub[s.do]} onClose={onClose}>
      <button type="button" className="btn ghost sm icon-only" onClick={onDup} aria-label={WT.wfStepDup} title={WT.wfStepDup}><Icon name="copy" /></button><button type="button" className="btn ghost sm icon-only" onClick={onDelete} aria-label={WT.wfStepDel} title={WT.wfStepDel}><Icon name="trash" /></button></Head>
    {shown ? <div className="note warn">{WT.problem[shown]}</div> : null}
    <L t={WT.wfStepName}><input className="input" value={s.name ?? ''} placeholder={WT.step[s.do]} maxLength={60} onChange={(e) => onChange({ ...s, name: e.target.value || undefined })} /></L>
    {s.do === 'if' ? <L t={WT.fCondsMust}><Conds v={s.conds} sources={sources} nameOf={nameOf} refs onChange={(conds) => onChange({ ...s, conds })} /></L> : null}
    {s.do === 'loop' ? <L t={WT.fFrom}><PickOne className="wide" items={recs.filter((x) => sources.find((y) => y.id === x.id)?.many)} value={s.from} placeholder={WT.problem.from} onChange={(from) => onChange({ ...s, from })} /></L> : null}
    {s.do === 'find' || s.do === 'add' ? <L t={WT.fTable}><TablePick className="wide" tables={tables} value={s.table} placeholder={WT.problem.table} onChange={(table) => { if (table !== s.table) onChange(s.do === 'find' ? { ...s, table, conds: { list: [] }, sort: undefined } : { ...s, table, set: [] }); }} /></L> : null}
    {s.do === 'find' && full ? <>
      <L t={WT.fConds} hint={WT.fFindHint}><Conds v={s.conds} fields={full.fields} sources={sources} nameOf={nameOf} onChange={(conds) => onChange({ ...s, conds })} /></L>
      <L t={WT.fSort}><div className="row nowrap"><FieldPick fields={full.fields.filter((f) => f.type !== 'button')} value={s.sort?.fid ?? ''} clear={WT.fSortNone} placeholder={WT.fSortNone} onChange={(fid) => onChange({ ...s, sort: fid ? { fid, dir: s.sort?.dir ?? 'asc' } : undefined })} />
        {s.sort ? <div className="bs-seg" role="group">{(['asc', 'desc'] as const).map((d) => <button type="button" key={d} aria-pressed={s.sort!.dir === d} className={s.sort!.dir === d ? 'on' : undefined} onClick={() => onChange({ ...s, sort: { fid: s.sort!.fid, dir: d } })}>{d === 'asc' ? WT.asc : WT.desc}</button>)}</div> : null}</div></L>
      <L t={WT.fNone}><div className="bs-seg" role="group">{(['go', 'stop'] as const).map((k) => <button type="button" key={k} aria-pressed={s.none === k} className={s.none === k ? 'on' : undefined} onClick={() => onChange({ ...s, none: k })}>{k === 'go' ? WT.fGo : WT.fStop}</button>)}</div></L></> : null}
    {s.do === 'set' ? <L t={WT.fTarget}><PickOne className="wide" items={recs} value={s.target} placeholder={WT.problem.record} onChange={(target) => { const same = sources.find((x) => x.id === target)?.table?.id === tb?.id; onChange({ ...s, target, set: same ? s.set : [] }); }} /></L> : null}
    {(s.do === 'add' || s.do === 'set') && full ? <L t={WT.fSets}><Sets list={s.set} table={full} sources={sources} nameOf={nameOf} recName={recName} onChange={(set) => onChange({ ...s, set })} /></L> : null}
    {s.do === 'msg' ? <>
      <L t={WT.fRefs}><PickMany items={refItems(sources, nameOf, (x) => isTo(x) || x.extra === '#by').map((x) => ({ ...x, label: `${x.group} · ${x.label}` }))} value={s.refs} placeholder={WT.pickField} onChange={(refs) => onChange({ ...s, refs })} /></L>
      <L t={WT.fUsers}><UsersPick value={s.users} onChange={(users) => onChange({ ...s, users })} /></L>
      <L t={WT.fGroups} hint={WT.fMsgHint}><PickMany items={groups.filter((g) => g.mine !== false || s.groups.includes(g.id)).map((g) => ({ id: g.id, label: g.name, icon: 'ft-group' }))} value={s.groups} placeholder={WT.fGroups} onChange={(v) => onChange({ ...s, groups: v })} /></L>
      <L t={WT.fTitle}><RefText value={s.title} label={WT.fTitle} sources={sources} name={nameOf} onChange={(title) => onChange({ ...s, title })} /></L>
      <L t={WT.fText}><RefText multi value={s.text} label={WT.fText} placeholder={WT.fTextPh} sources={sources} name={nameOf} onChange={(text) => onChange({ ...s, text })} /></L></> : null}
    {s.do === 'http' ? <>
      <L t={WT.fUrl} hint={WT.fHttpHint}><RefText value={s.url} label={WT.fUrl} placeholder="https://" sources={sources} name={nameOf} onChange={(url) => onChange({ ...s, url: url.trim() })} /></L>
      <L t={WT.fBody}><RefText multi mono value={s.body} label={WT.fBody} placeholder={'{ "id": "" }'} sources={sources} name={nameOf} onChange={(b) => onChange({ ...s, body: b })} /></L></> : null}
  </>;
}

/** 条件：左边是表里的字段（fields）或者前面步骤的值（refs），右边填固定的或者引用 */
function Conds({ v, fields, refs, sources, nameOf, onChange }: { v: W.WfConds; fields?: Field[]; refs?: boolean; sources: W.Source[]; nameOf: (id: string) => string; onChange: (v: W.WfConds) => void }) {
  const { users } = useContext(BaseCtx);
  const left = (src: string): Field | undefined => { if (!refs) return fields?.find((f) => f.id === src); const x = W.resolveRef(src, sources); return x?.field ?? (x?.extra ? { id: src, name: '', type: x.extra === '#count' ? 'number' : x.extra === '#by' ? 'user' : 'date' } : undefined); };
  const set = (i: number, c: W.WfCond) => onChange({ ...v, list: v.list.map((x, j) => (j === i ? c : x)) });
  const swap = (i: number, src: string) => { const f = left(src), op = v.list[i].op; onChange({ ...v, list: v.list.map((x, j) => (j === i ? { src, op: opsFor(f).some((o) => o.id === op) ? op : 'eq', val: '' } : x)) }); };
  return <div className="wf-conds">
    {v.list.length > 1 ? <div className="bs-seg" role="group">{[false, true].map((k) => <button type="button" key={String(k)} aria-pressed={!!v.any === k} className={!!v.any === k ? 'on' : undefined} onClick={() => onChange({ ...v, any: k || undefined })}>{WT.match}{k ? WT.any : WT.all}{WT.condsTail}</button>)}</div> : null}
    {v.list.map((c, i) => { const f = left(c.src); return <div key={i} className="wf-cond">
      <div className="row nowrap">{refs ? <RefPick sources={sources} name={nameOf} value={c.src} placeholder={WT.pickField} onChange={(src) => swap(i, src)} /> : <FieldPick fields={(fields ?? []).filter((x) => x.type !== 'button')} value={c.src} placeholder={WT.pickField} onChange={(src) => swap(i, src)} />}
        <button type="button" className="btn ghost sm icon-only" onClick={() => onChange({ ...v, list: v.list.filter((_, j) => j !== i) })} aria-label={WT.del} title={WT.del}><Icon name="x" /></button></div>
      <div className="row nowrap"><PickOne className="bs-op" items={opsFor(f)} value={c.op} placeholder={WT.cond} width={140} onChange={(op) => set(i, { ...c, op: op as FilterOp })} />
        {opNoVal(c.op) ? null : c.ref !== undefined ? <RefPick sources={sources} name={nameOf} value={c.ref} onChange={(ref) => set(i, { src: c.src, op: c.op, ref })} /> : <ValueInput f={f} users={users} val={c.val ?? ''} vals={c.vals} onChange={(x) => set(i, { src: c.src, op: c.op, ...x })} />}
        {opNoVal(c.op) || !sources.length ? null : <button type="button" className={cx('btn ghost sm icon-only', c.ref !== undefined && 'on')} aria-pressed={c.ref !== undefined} title={c.ref !== undefined ? WT.fixed : WT.fromRef} aria-label={c.ref !== undefined ? WT.fixed : WT.fromRef} onClick={() => set(i, c.ref !== undefined ? { src: c.src, op: c.op, val: '' } : { src: c.src, op: c.op, ref: '' })}><Icon name={c.ref !== undefined ? 'pen' : 'ft-link'} /></button>}</div>
    </div>; })}
    <button type="button" className="btn ghost sm bs-opt-add" onClick={() => onChange({ ...v, list: [...v.list, { src: '', op: 'eq', val: '' }] })}><Icon name="plus" />{WT.cond}</button>
  </div>;
}

/** 要填的字段 */
function Sets({ list, table, sources, nameOf, recName, onChange }: { list: W.WfSet[]; table: Table; sources: W.Source[]; nameOf: (id: string) => string; recName: (x: W.Source) => string; onChange: (l: W.WfSet[]) => void }) {
  const { users } = useContext(BaseCtx), fields = table.fields.filter(W.wfAssignable), set = (i: number, x: W.WfSet) => onChange(list.map((y, j) => (j === i ? x : y)));
  const free = fields.filter((f) => !list.some((x) => x.fid === f.id)), fresh = (f: Field): W.WfSet => ({ fid: f.id, how: W.wfHows(f, sources)[0] });
  return <div className="wf-conds">
    {list.map((x, i) => { const f = fields.find((y) => y.id === x.fid), same = sources.filter((y) => y.table && y.table.id === f?.to); return <div key={i} className="wf-cond">
      <div className="row nowrap"><FieldPick fields={fields.filter((y) => y.id === x.fid || free.includes(y))} value={x.fid} placeholder={WT.pickField} onChange={(v) => { const g = fields.find((y) => y.id === v); if (g) set(i, fresh(g)); }} />
        {f ? <PickOne className="bs-op" items={W.wfHows(f, sources).map((h) => ({ id: h, label: WT.how[h] }))} value={x.how} placeholder="" width={190} onChange={(h) => set(i, { fid: x.fid, how: h as W.WfHow, ...(h === 'rec' ? { ref: same[0]?.id } : {}) })} /> : null}
        <button type="button" className="btn ghost sm icon-only" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label={WT.del} title={WT.del}><Icon name="x" /></button></div>
      {!f ? null : x.how === 'val' ? <FieldInput f={f} v={x.val} users={users} onChange={(v) => set(i, { ...x, val: v })} />
        : x.how === 'tpl' ? <RefText multi={f.type === 'text'} value={String(x.val ?? '')} label={f.name} sources={sources} name={nameOf} onChange={(v) => set(i, { ...x, val: v })} />
          : x.how === 'ref' ? <RefPick sources={sources} name={nameOf} value={x.ref ?? ''} ok={refFits(f)} onChange={(ref) => set(i, { ...x, ref })} />
            : x.how === 'rec' ? <PickOne items={same.map((y) => ({ id: y.id, label: recName(y), icon: FT[f.type][0] }))} value={x.ref ?? ''} placeholder={WT.problem.record} onChange={(ref) => set(i, { ...x, ref })} /> : null}
    </div>; })}
    {free.length ? <FieldPick className="add" fields={free} value="" placeholder={WT.pickField} onChange={(v) => { const g = free.find((y) => y.id === v); if (g) onChange([...list, fresh(g)]); }} /> : null}
  </div>;
}
