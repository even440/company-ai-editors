/**
 * 一条记录的面板（照 Lark：从右边滑出来，表格还在左边看得见；上一条 / 下一条接着翻）。手机上占满整屏。
 * 有流程字段时分「详情 / 流程」两页；点流程的格子、卡片进来的先开「流程」页。
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Confirm, Field as FieldRow, Icon } from '../shell/ui';
import { ButtonCell, FieldInput } from './cells';
import { BT } from './i18n';
import { WT } from './i18n-wf';
import { FT, hasFlow, imgsOf, titleOf, val, type Content, type FileVal, type Rec, type UserMap } from './model';
import { StageChain, StageFlow } from './stage';

export type RecTab = 'info' | 'flow';
export function RecordPanel({ c, rec, users, ro, tab, onTab, pos, onStep, onSet, onAddImgs, onDelImg, onDelete, onClose }: {
  c: Content; rec: Rec; users: UserMap; ro: boolean; tab: RecTab; onTab: (t: RecTab) => void;
  /** 在现在这个视图里是第几条、一共几条（不在视图里是 -1）；onStep 往前往后翻 */
  pos: { i: number; n: number }; onStep: (d: number) => void;
  onSet: (rid: string, fid: string, v: unknown) => void; onAddImgs: (rid: string, fid: string, files: FileVal[]) => void; onDelImg: (rid: string, fid: string, id: string) => void; onDelete: (rid: string) => void; onClose: () => void }) {
  const [ask, setAsk] = useState(false), body = useRef<HTMLDivElement>(null), box = useRef<HTMLElement>(null);
  const flows = c.fields.filter((f) => f.type === 'stage'), at = flows.length ? tab : 'info';
  // 流程现在这个节点要处理的字段：标出来，一眼看得到该填哪几项
  const todo = new Set(flows.flatMap((f) => { const s = f.flow?.steps?.[String(rec.v[f.id] ?? '')]; return [...(s?.show ?? []), ...(s?.need ?? []).map((x) => x.fid)]; }));
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [rec.id, at]);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !ask && !document.querySelector('#overlay')) onClose(); };
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k);
  }, [onClose, ask]);
  return createPortal(<>
    <div className="bs-side-scrim" onClick={onClose} />
    <aside ref={box} className="bs-side" role="dialog" aria-label={WT.rec} tabIndex={-1}>
      <div className="bs-side-h">
        <button type="button" className="btn ghost sm icon-only" disabled={pos.i <= 0} onClick={() => onStep(-1)} aria-label={WT.prevRec} title={WT.prevRec}><Icon name="up" /></button>
        <button type="button" className="btn ghost sm icon-only" disabled={pos.i < 0 || pos.i >= pos.n - 1} onClick={() => onStep(1)} aria-label={WT.nextRec} title={WT.nextRec}><Icon name="down" /></button>
        {pos.i >= 0 ? <span className="muted fine">{pos.i + 1} / {pos.n}</span> : null}<span className="spacer" />
        {ro ? null : <button type="button" className="btn ghost sm icon-only" onClick={() => setAsk(true)} aria-label={WT.del} title={WT.del}><Icon name="trash" /></button>}
        <button type="button" className="btn ghost sm icon-only" onClick={onClose} aria-label={WT.close} title={WT.close}><Icon name="x" /></button>
      </div>
      <h2 className="bs-side-t">{titleOf(c, rec)}</h2>
      {flows.length ? <div className="bs-side-tabs" role="tablist">{(['info', 'flow'] as const).map((k) => <button type="button" key={k} role="tab" aria-selected={at === k} className={at === k ? 'on' : undefined} onClick={() => onTab(k)}><Icon name={k === 'info' ? 'list' : FT.stage[0]} />{k === 'info' ? WT.details : WT.flow}</button>)}</div> : null}
      <div ref={body} className="bs-side-b">
        {at === 'flow' ? flows.map((f) => <StageFlow key={f.id} c={c} f={f} r={rec} users={users} ro={ro} onSet={onSet} onAddImgs={onAddImgs} onDelImg={onDelImg} />)
          : <div className="bs-rec">{c.fields.map((f) => <FieldRow key={f.id} label={<><Icon name={FT[f.type][0]} /> {f.name}{todo.has(f.id) ? <span className="bs-todo" aria-hidden="true" /> : null}</>} htmlFor={'br-' + f.id}>
            {f.type === 'button' ? <ButtonCell f={f} r={rec} />
              : f.type === 'stage' ? <StageChain f={f} v={rec.v[f.id]} onPick={ro ? undefined : (name) => (hasFlow(f) ? onTab('flow') : onSet(rec.id, f.id, name === rec.v[f.id] ? '' : name))} />
                : <FieldInput id={'br-' + f.id} f={f} v={val(f, rec)} users={users} disabled={ro} onChange={(v) => onSet(rec.id, f.id, v)} imgs={f.type === 'text' ? { files: imgsOf(f, rec), add: (x) => onAddImgs(rec.id, f.id, x), del: (id) => onDelImg(rec.id, f.id, id) } : undefined} />}
          </FieldRow>)}</div>}
      </div>
    </aside>
    {ask ? <Confirm title={BT.delRec} text={BT.delRecAsk} ok={WT.del} danger onOk={() => { onDelete(rec.id); onClose(); }} onClose={() => setAsk(false)} /> : null}
  </>, document.body);
}
