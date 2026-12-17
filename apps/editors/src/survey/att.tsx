/**
 * 问卷里附加的文档（2026-12-17，用户：「问卷里支持附加文档」）：说明下面、每道题下面都能附加，从电脑上传或者选一份在线文档；填写的人点开看。
 * - 上传的文件挂在这份问卷上，能填问卷的人就能看：图片在页面里看大图，别的另开一页
 * - 在线文档按它自己的分享设置，附加不等于授权：useLinked 问宿主打不打得开，出题的人看到「还有几位同事打不开」和「去设置分享」。
 *   点开由宿主在页面上盖一层（open-doc），不跳走，填到一半的不丢；不登录的外部填写人用宿主给的地址另开一页
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtSize, type Kind, type LinkedDoc } from '@cai/bridge';
import { useHost, useSession } from '../shell/session';
import { ITile, Icon, Modal, cx, toast } from '../shell/ui';
import { T } from './i18n';
import { ATT_MAX, type Att } from './model';

const A = T.att;
const TILE: Record<Kind, [string, string]> = { doc: ['doc', 'blue'], sheet: ['sheet', 'green'], slides: ['slides', 'orange'], base: ['base', 'purple'], survey: ['survey', 'yellow'], mind: ['mind', 'teal'], board: ['board', 'green'], flow: ['flow', 'orange'], file: ['file', 'gray'] };
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isImage = (a: Att) => a.src === 'file' && !!a.mime?.startsWith('image/') && a.mime !== 'image/svg+xml';

/* ---------- 在线文档现在的样子 ---------- */

/** null：还没问到，或者宿主没有这个接口；问到了里面没有的，就是文档不在了 */
type Linked = Map<string, LinkedDoc> | null;
const Ctx = createContext<Linked>(null);

/** 整份问卷问一次，各处附件共用。附加的变了、宿主说变了、切回这个窗口（可能刚在别处改了分享）时重新问 */
export function LinkedDocs({ ids, children }: { ids: string[]; children: ReactNode }) {
  const s = useSession(), key = ids.join(',');
  const [got, setGot] = useState<Linked>(null), turn = useRef(0);
  const load = useCallback(() => {
    const n = ++turn.current;
    if (!key) { setGot(null); return; }
    // 问不到就照附加时记的名字显示，点不开而已，不打断填写
    s.client.linkedDocs(key.split(',')).then((r) => { if (n === turn.current) setGot(r ? new Map(r.docs.map((d) => [d.id, d])) : null); }).catch(() => undefined);
  }, [s, key]);
  useEffect(load, [load]);
  useEffect(() => { window.addEventListener('focus', load); return () => window.removeEventListener('focus', load); }, [load]);
  useHost((m) => { if (m.type === 'linked-changed') load(); });
  return <Ctx.Provider value={got}>{children}</Ctx.Provider>;
}

/* ---------- 附件的列表 ---------- */

/** onRemove 给了才能移除，也只有这时提醒谁打不开（出题的人） */
export function AttList({ list, onRemove }: { list: Att[] | undefined; onRemove?: (id: string) => void }) {
  const s = useSession(), linked = useContext(Ctx), [view, setView] = useState<Att | null>(null);
  if (!list?.length) return null;
  const url = (a: Att, download = false) => s.client.assetUrl(a.id) + (download ? '&download=1' : '');
  return <ul className="sv-atts" aria-label={A.title}>
    {list.map((a) => {
      const d = a.src === 'doc' ? linked?.get(a.id) : undefined;
      const gone = a.src === 'doc' && !!linked && !d, name = d?.title || a.name || A.title;
      const [icon, tint] = a.src === 'doc' ? TILE[d?.open ? d.kind : a.kind ?? 'doc'] : TILE.file;
      const label = <><span className="sv-att-ic">{isImage(a) ? <img src={url(a)} alt="" loading="lazy" /> : <ITile icon={icon} tint={tint} size="sm" />}</span><span className="sv-att-n">{name}</span></>;
      // 不登录的人（没有成员编号）只有宿主给了地址的才打得开
      const guest = !s.doc.user.id;
      const note = a.src === 'file' ? (a.size ? fmtSize(a.size) : '') : gone ? A.gone : d && !d.open ? (guest ? A.closed : A.noPerm) : '';
      const shut = onRemove ? d?.shut : undefined, warn = shut ? [shut.people ? A.shutPeople(shut.people) : '', shut.outside ? A.shutOutside : ''].filter(Boolean) : [];
      return <li key={a.id} className={cx('sv-att', gone && 'gone')} data-att={a.id}>
        <div className="sv-att-r">
          {isImage(a) ? <button type="button" className="sv-att-o" title={A.open} onClick={() => setView(a)}>{label}</button>
            : a.src === 'file' ? <a className="sv-att-o" title={A.open} href={url(a)} target="_blank" rel="noreferrer">{label}</a>
            : d?.url ? <a className="sv-att-o" title={A.open} href={new URL(d.url, s.api).href} target="_blank" rel="noreferrer">{label}</a>
            : d && !guest ? <button type="button" className="sv-att-o" title={A.open} onClick={() => s.send({ type: 'open-doc', target: a.id, title: name })}>{label}</button>
            : <span className="sv-att-o">{label}</span>}
          {note ? <span className="muted sv-att-s">{note}</span> : null}
          {onRemove ? <button type="button" className="btn ghost sm icon-only" onClick={() => onRemove(a.id)} aria-label={`${A.remove} ${name}`} title={A.remove}><Icon name="x" /></button> : null}
        </div>
        {warn.length ? <p className="sv-att-w"><Icon name="warn" /><span>{warn.join(' · ')} <button type="button" className="sv-att-l" onClick={() => s.send({ type: 'open-doc', target: a.id, title: name, share: true })}>{A.share}</button></span></p> : null}
      </li>;
    })}
    {view ? <Modal wide title={view.name || A.title} onClose={() => setView(null)} footer={/* 问卷禁止下载时外面的人取不到下载地址，不给这个按钮 */ s.doc.user.id ? <a className="btn" href={url(view, true)} download={view.name}><Icon name="download" />{A.download}</a> : undefined}><div className="sv-att-v"><img src={url(view)} alt={view.name} /></div></Modal> : null}
  </ul>;
}

/* ---------- 附加 ---------- */

/** 「附加文档」按钮和弹窗：上面从电脑上传，下面选在线文档（宿主没有这个接口时只有上传）。onAdd 返回没加进去的份数（到上限了） */
export function AttAdd({ list, onAdd }: { list: Att[] | undefined; onAdd: (a: Att[]) => number }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn ghost sm sv-att-add" onClick={() => setOpen(true)}><Icon name="clip" />{A.add}</button>
    {open ? <AttModal have={list ?? []} onAdd={(a) => { if (onAdd(a)) toast(A.full(ATT_MAX)); }} onClose={() => setOpen(false)} /> : null}
  </>;
}

function AttModal({ have, onAdd, onClose }: { have: Att[]; onAdd: (a: Att[]) => void; onClose: () => void }) {
  const s = useSession(), input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0), [q, setQ] = useState(''), [docs, setDocs] = useState<LinkedDoc[] | null>(null), [off, setOff] = useState(false), [err, setErr] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const close = useRef(onClose); close.current = onClose;
  const shut = useCallback(() => close.current(), []);
  useEffect(() => {
    let on = true;
    setDocs(null); setErr('');
    const h = setTimeout(() => s.client.pickDocs(q.trim()).then((r) => { if (!on) return; if (r) setDocs(r.docs); else setOff(true); }).catch((e) => { if (on) { setDocs([]); setErr(A.readFail + errMsg(e)); } }), q.trim() ? 300 : 0);
    return () => { on = false; clearTimeout(h); };
  }, [s, q]);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(files.length);
    const done: Att[] = [];
    for (const f of files) {
      try { const r = await s.client.upload(f); done.push({ id: r.id, src: 'file', name: r.name || f.name, size: r.size ?? f.size, mime: r.mime || f.type }); }
      catch (e) { toast(`${A.uploadFail}${f.name} · ${errMsg(e)}`); }
    }
    // 传的过程中关了弹窗也照样附加上：人已经选了这几个文件
    if (done.length) onAdd(done);
    if (!alive.current) return;
    setBusy(0);
    if (done.length === files.length) shut();
  };
  return <Modal title={A.modal} onClose={shut} footer={<button type="button" className="btn" onClick={shut}>{A.done}</button>}>
    <input ref={input} type="file" multiple hidden onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void upload(files); }} />
    <button type="button" className="btn sv-att-up" disabled={busy > 0} onClick={() => input.current?.click()}><Icon name="upload" />{busy ? A.uploading(busy) : A.upload}</button>
    {off ? null : <>
      <label className="field-l" htmlFor="sv-att-q">{A.or}</label>
      <input id="sv-att-q" className="input" value={q} placeholder={A.search} onChange={(e) => setQ(e.target.value)} />
      {!q.trim() && docs?.length ? <p className="fine">{A.recent}</p> : null}
      <ul className="sv-att-p">
        {docs === null ? <li className="muted"><span className="spin" role="status" /></li> : err ? <li className="muted">{err}</li> : !docs.length ? <li className="muted">{q.trim() ? A.none : A.noRecent}</li>
          : docs.map((d) => { const on = have.some((x) => x.id === d.id), [icon, tint] = TILE[d.kind] ?? TILE.doc;
            return <li key={d.id}><button type="button" className="pick-i" disabled={on} onClick={() => onAdd([{ id: d.id, src: 'doc', name: d.title, kind: d.kind }])}><ITile icon={icon} tint={tint} size="sm" /><span className="sv-att-n">{d.title}</span>{on ? <span className="muted sv-att-s">{A.added}</span> : d.where ? <span className="muted sv-att-s">{d.where}</span> : null}</button></li>; })}
      </ul>
    </>}
  </Modal>;
}
