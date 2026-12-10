/**
 * 表格视图：@tanstack/react-table 9 负责列模型（表头、按行取格子），格子直接可编辑，行按滚动位置只画看得见的那一段（几千行也不卡）。
 * 筛选 / 排序 / 隐藏字段不交给 react-table，而是在 model.ts 里按视图算好再喂进来，这样五种视图共用同一套逻辑。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { constructTable, createColumnHelper, tableFeatures, type Table } from '@tanstack/react-table';
import { useSession } from '../shell/session';
import { Confirm, Icon, cx } from '../shell/ui';
import { AttachPop, ButtonCell, CellView, ImgChips, ImgView, MenuItem, Picker, Popover, ScanModal, Stars, pastedImages, uploadImgs } from './cells';
import { BT } from './i18n';
import { FT, clampW, dateInput, dateStore, imgsOf, isAuto, isChoice, isListType, isNumeric, isUserType, locOf, locSet, val, type Content, type Field, type FileVal, type Rec, type UserMap, type View } from './model';

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Rec>();

/**
 * 给 constructTable 用的最简反应式绑定。react-table 自带的 useTable 用 @tanstack/react-store 的 atom 并依赖 React hook，
 * 而这个仓库的根目录被提升了一份 React 18（@radix-ui 的 peer），react-table 拿到的是那一份，hook 会报「Invalid hook call」。
 * 这里的表格实例随列和数据重建、从不改状态，所以只需要：可写 atom 存值，只读 atom 算一次缓存起来，任何可写 atom 一变就全部作废。
 * 等 vite 配了 resolve.dedupe（或根目录的 React 和 apps/editors 一致）以后，可以换回 useTable。
 */
type Bindings = Table<typeof features, Rec>['_reactivity'];
function staticBindings(): Bindings {
  let epoch = 0;
  const noSub = () => ({ unsubscribe() { /* 没有订阅者 */ } });
  const b = {
    createOptionsStore: false, wrapExternalAtoms: false,
    addSubscription() { /* 不接外部 atom */ }, batch: (fn: () => void) => fn(), schedule: (fn: () => void) => queueMicrotask(fn), untrack: <T,>(fn: () => T) => fn(),
    createWritableAtom: <T,>(value: T) => { let v = value; return { get: () => v, set: (u: T | ((p: T) => T)) => { v = typeof u === 'function' ? (u as (p: T) => T)(v) : u; epoch++; }, subscribe: noSub }; },
    createReadonlyAtom: <T,>(fn: () => T) => { let at = -1, v: T; return { get: () => { if (at !== epoch) { v = fn(); at = epoch; } return v; }, subscribe: noSub }; },
  };
  return b as unknown as Bindings;
}
/** 每种字段的列宽 */
const WIDTH: Record<Field['type'], number> = {
  text: 190, select: 130, multi: 200, user: 140, date: 130, number: 120, check: 90, url: 220,
  currency: 140, progress: 150, rating: 130, phone: 150, email: 200, attach: 180, autonum: 100, created: 160, updated: 160, creator: 140, editor: 140,
  group: 180, formula: 150, lookup: 170, stage: 170, button: 120, location: 200, barcode: 160, sign: 120, duplex: 200, link: 200,
};
/** 带时间的日期要宽一点 */
const widthOf = (f: Field) => (f.type === 'date' && f.time ? 170 : WIDTH[f.type]);
const RH = 36, OVERSCAN = 12;
/** 右键一次最多插入几行、几列 */
const MAX_ROWS = 100, MAX_COLS = 20;

export interface GridProps {
  c: Content; view: View; recs: Rec[]; fields: Field[]; users: UserMap; ro: boolean;
  onSet: (rid: string, fid: string, v: unknown) => void;
  /** 文本格子里贴的图片：接在后面、按文件编号去掉 */
  onAddImgs: (rid: string, fid: string, files: FileVal[]) => void;
  onDelImg: (rid: string, fid: string, id: string) => void;
  onOpen: (rid: string) => void;
  /** 新增一条记录，返回编号 */
  onAdd: () => string;
  onFieldMenu: (f: Field, at: { x: number; y: number }) => void;
  onAddField: () => void;
  /** 拖表头的竖线调了列宽；null 是双击竖线、回到默认宽度 */
  onWidth: (fid: string, w: number | null) => void;
  /** 右键菜单：在这条记录的上面 / 下面插入几条空记录 */
  onInsertRecs: (rid: string, below: boolean, n: number) => void;
  /** 右键菜单：在这个字段的左边 / 右边插入几个文本字段 */
  onInsertFields: (fid: string, right: boolean, n: number) => void;
  onDelete: (rid: string) => void;
}

/**
 * 右键菜单里带数量的一项（「向上插入 [3] 行」）：点这一项就做，数量在中间的小框里改，框里按回车也做。
 * 外层不用 button：按钮里不能再放输入框
 */
function CountItem({ icon, text, max, onRun }: { icon: string; text: readonly [string, string]; max: number; onRun: (n: number) => void }) {
  const [raw, setRaw] = useState('1');
  const n = Math.max(1, Math.min(max, Math.floor(Number(raw)) || 1));
  return <div className="dmenu-i bs-cnt" role="menuitem" tabIndex={0} onClick={() => onRun(n)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onRun(n); } }}>
    <Icon name={icon} /><span className="bs-cnt-t">{text[0]}</span>
    <input className="input bs-cnt-n" type="number" inputMode="numeric" min={1} max={max} value={raw} aria-label={BT.insCount} onClick={(e) => e.stopPropagation()} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setRaw(e.target.value)} />
    <span className="bs-cnt-t">{text[1]}</span>
  </div>;
}

export function GridView({ c, view, recs, fields, users, ro, onSet, onAddImgs, onDelImg, onOpen, onAdd, onFieldMenu, onAddField, onWidth, onInsertRecs, onInsertFields, onDelete }: GridProps) {
  const s = useSession();
  const columns = useMemo(() => helper.columns(fields.map((f) => helper.accessor((r: Rec) => val(f, r), { id: f.id, header: f.name }))), [fields]);
  // 只用 react-table 的列模型（列定义、表头分组、按行取格子），实例随列和数据重建；为什么不用 useTable 见 staticBindings 的注释
  const table = useMemo(() => constructTable({ features: { ...features, coreReactivityFeature: staticBindings() }, columns, data: recs, getRowId: (r) => r.id }), [columns, recs]);
  const byId = useMemo(() => new Map(c.fields.map((f) => [f.id, f])), [c.fields]);
  const [edit, setEdit] = useState<{ rid: string; fid: string } | null>(null);
  const [pick, setPick] = useState<{ rid: string; fid: string; at: { x: number; y: number } } | null>(null);
  /** 只能扫码录入的条码：点格子直接开摄像头 */
  const [scan, setScan] = useState<{ rid: string; fid: string } | null>(null);
  /** 文本格子里正在传的图片：「记录:字段」→ 还有几张 */
  const [sending, setSending] = useState<Record<string, number>>({});
  /** 点开看大图：哪个格子的第几张 */
  const [img, setImg] = useState<{ rid: string; fid: string; at: number } | null>(null);
  /** 正在拖哪一列的竖线、拖到多宽了（松手才存进视图） */
  const [drag, setDrag] = useState<{ fid: string; w: number } | null>(null);
  /** 右键菜单：哪条记录、点在哪个字段的格子上（点在行号上没有字段） */
  const [ctx, setCtx] = useState<{ rid: string; fid?: string; at: { x: number; y: number } } | null>(null);
  const [del, setDel] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0), [vh, setVh] = useState(600);
  const pendingBottom = useRef(false);

  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setVh(el.clientHeight)); ro.observe(el); setVh(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const onScroll = useCallback(() => { const el = wrap.current; if (el) setScrollTop(el.scrollTop); }, []);
  useEffect(() => { if (pendingBottom.current && wrap.current) { pendingBottom.current = false; wrap.current.scrollTop = wrap.current.scrollHeight; } });
  // 只读、或者字段被删掉 / 换了类型时收起编辑状态
  useEffect(() => { if (ro) { setEdit(null); setPick(null); } }, [ro]);

  const rows = table.getRowModel().rows;
  const start = Math.max(0, Math.floor(scrollTop / RH) - OVERSCAN), end = Math.min(rows.length, Math.ceil((scrollTop + vh) / RH) + OVERSCAN);
  // 行号列按位数加宽，几千行时 4 位数字也放得下
  const nw = Math.max(44, 18 + String(rows.length).length * 8);
  /** 列宽：正在拖的 → 这个视图里拖过的 → 这种字段的默认宽度 */
  const wOf = (f: Field) => (drag?.fid === f.id ? drag.w : view.widths?.[f.id] ?? widthOf(f));
  const total = fields.reduce((s, f) => s + wOf(f), 0) + nw + 44;
  /**
   * 按住表头右边的竖线拖：跟着鼠标改宽度，松手存进视图（只读的人也能拖，只是不保存）。
   * 指针抓在竖线上，松手后的那一下点击也落在竖线上、不会冒到表头去打开字段菜单
   */
  const startResize = (e: React.PointerEvent<HTMLElement>, f: Field) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget, x0 = e.clientX, w0 = wOf(f);
    let w = w0;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { w = clampW(w0 + ev.clientX - x0); setDrag({ fid: f.id, w }); };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); setDrag(null); if (w !== w0) onWidth(f.id, w); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    setDrag({ fid: f.id, w });
  };
  /** 在一行上点右键：正在打字的输入框里留给浏览器自己的菜单（粘贴、拼写） */
  const rowMenu = (e: React.MouseEvent, rid: string, fid?: string) => {
    if ((e.target as Element | null)?.closest?.('.bs-cellin')) return;
    e.preventDefault(); setEdit(null); setPick(null); setCtx({ rid, fid, at: { x: e.clientX, y: e.clientY } });
  };
  const closeCtx = useCallback(() => setCtx(null), []);
  const cols = fields.length + 2;

  const commitText = (rid: string, f: Field, raw: string, old: unknown) => { onSet(rid, f.id, isNumeric(f.type) ? (raw.trim() === '' || !Number.isFinite(Number(raw)) ? '' : Number(raw)) : f.type === 'date' ? dateStore(f, raw) : f.type === 'location' ? locSet(old, raw) : raw); setEdit(null); };
  /**
   * 文本格子的输入框里粘贴了图片：传上去、接在这个格子的图片后面。输入框不收起来，字可以接着打；
   * 传的时候格子右边转圈，传完换成小图（传完时输入框已经收起来了也一样记得上，按记录和字段的编号记）
   */
  const pasteImgs = async (rid: string, fid: string, files: File[]) => {
    const key = rid + ':' + fid, bump = (d: number) => setSending((o) => { const n = (o[key] ?? 0) + d, next = { ...o }; if (n > 0) next[key] = n; else delete next[key]; return next; });
    bump(files.length);
    const done = await uploadImgs(s, files);
    bump(-files.length);
    if (done.length) onAddImgs(rid, fid, done);
  };
  const clickCell = (e: React.MouseEvent<HTMLTableCellElement>, rid: string, f: Field, v: unknown) => {
    const r = e.currentTarget.getBoundingClientRect();
    // 附件只读时也能点开看、下载；评分的星星自己接点击；系统字段不能改
    if (f.type === 'attach') { if (ro && !(Array.isArray(v) && v.length)) return; setEdit(null); setPick({ rid, fid: f.id, at: { x: r.left, y: r.bottom + 2 } }); return; }
    // 签字要画板：打开这条记录的弹窗去签（只读时也能点开看是谁签的）
    if (f.type === 'sign') { onOpen(rid); return; }
    if (ro || isAuto(f.type) || f.type === 'rating' || f.type === 'button') return;
    if (f.type === 'check') { onSet(rid, f.id, !v); return; }
    if (isChoice(f.type) || isListType(f.type) || isUserType(f.type)) { setEdit(null); setPick({ rid, fid: f.id, at: { x: r.left, y: r.bottom + 2 } }); return; }
    if (f.type === 'barcode' && f.scan) { setEdit(null); setPick(null); setScan({ rid, fid: f.id }); return; }
    setPick(null); setEdit({ rid, fid: f.id });
  };
  /** 能直接在格子里打字的类型 */
  const typed = (f: Field) => !isAuto(f.type) && !isChoice(f.type) && !isListType(f.type) && !['user', 'check', 'rating', 'attach', 'button', 'sign'].includes(f.type) && !(f.type === 'barcode' && f.scan);
  const addRow = () => { const id = onAdd(); const f = fields.find((x) => x.type === 'text') ?? fields.find(typed); pendingBottom.current = true; if (f) setEdit({ rid: id, fid: f.id }); };
  const pickField = pick ? byId.get(pick.fid) : undefined, pickRec = pick ? recs.find((r) => r.id === pick.rid) : undefined;
  const closePick = useCallback(() => setPick(null), []);
  const imgRec = img ? recs.find((r) => r.id === img.rid) : undefined, imgField = img ? byId.get(img.fid) : undefined;
  const imgFiles = imgRec && imgField ? imgsOf(imgField, imgRec) : [];

  return <div ref={wrap} className="bs-wrap" onScroll={onScroll}>
    <table className={cx('bs-grid', !ro && 'editable')} style={{ width: total }}>
      <colgroup><col style={{ width: nw }} />{fields.map((f) => <col key={f.id} style={{ width: wOf(f) }} />)}<col /></colgroup>
      <thead>{table.getHeaderGroups().map((g) => <tr key={g.id}><th className="bs-n">#</th>
        {g.headers.map((h) => { const f = byId.get(h.column.id)!; const s = view.sort?.fid === f.id ? view.sort.dir : null; return <th key={h.id} title={`${f.name}（${FT[f.type][1]}）`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onFieldMenu(f, { x: r.left, y: r.bottom + 2 }); }} onContextMenu={(e) => { e.preventDefault(); onFieldMenu(f, { x: e.clientX, y: e.clientY }); }}>
          <span className="bs-th"><Icon name={FT[f.type][0]} /><b>{h.isPlaceholder ? null : String(h.column.columnDef.header ?? f.name)}</b>{s ? <Icon className="bs-sort" name={s === 'asc' ? 'up' : 'down'} /> : null}</span>
          <i className={cx('bs-rz', drag?.fid === f.id && 'on')} role="separator" aria-orientation="vertical" title={BT.resizeTip} onPointerDown={(e) => startResize(e, f)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); onWidth(f.id, null); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }} /></th>; })}
        <th className="bs-addf">{ro ? null : <button type="button" className="btn ghost sm icon-only" onClick={onAddField} aria-label="添加字段" title="添加字段"><Icon name="plus" /></button>}</th></tr>)}</thead>
      <tbody>
        {start > 0 ? <tr aria-hidden="true"><td colSpan={cols} style={{ height: start * RH, padding: 0, border: 0 }} /></tr> : null}
        {rows.slice(start, end).map((row, i) => <tr key={row.id} className={cx('bs-row', ctx?.rid === row.id && 'ctx')}>
          <td className="bs-n click" title="打开记录" onClick={() => onOpen(row.id)} onContextMenu={(e) => rowMenu(e, row.id)}>{start + i + 1}</td>
          {row.getAllCells().map((cell) => { const f = byId.get(cell.column.id)!, v = cell.getValue(); const editing = edit && edit.rid === row.id && edit.fid === f.id;
            // 文本格子里贴的图片：字后面跟小图；正在改字时小图浮在输入框右边（只是看得到，点不到，免得一点就把输入框收了）
            const imgs = f.type === 'text' ? imgsOf(f, row.original) : [], busy = f.type === 'text' ? sending[row.id + ':' + f.id] ?? 0 : 0, pics = imgs.length > 0 || busy > 0;
            return <td key={cell.id} className={cx('bs-cell', isNumeric(f.type) && f.type !== 'rating' && f.type !== 'progress' && 'num', isAuto(f.type) && 'auto', editing && 'editing')} onClick={(e) => clickCell(e, row.id, f, v)} onContextMenu={(e) => rowMenu(e, row.id, f.id)}>
              {editing ? <><input className="bs-cellin" autoFocus style={pics ? { paddingRight: 16 + Math.min(imgs.length, 3) * 28 + (imgs.length > 3 ? 24 : 0) + (busy ? 18 : 0) } : undefined}
                onPaste={f.type === 'text' ? (e) => { const files = pastedImages(e.clipboardData); if (files.length) { e.preventDefault(); void pasteImgs(row.id, f.id, files); } } : undefined} type={isNumeric(f.type) ? 'number' : f.type === 'date' ? (f.time ? 'datetime-local' : 'date') : f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : 'text'} step="any" defaultValue={f.type === 'date' ? dateInput(f, v) : f.type === 'location' ? (typeof v === 'string' ? v : locOf(v)?.addr ?? '') : v == null ? '' : String(v)}
                onBlur={(e) => commitText(row.id, f, e.target.value, v)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitText(row.id, f, e.currentTarget.value, v); } else if (e.key === 'Escape') { e.preventDefault(); setEdit(null); } }} />{pics ? <span className="bs-cellimgs"><ImgChips files={imgs} busy={busy} /></span> : null}</>
                : pics ? <span className="bs-tx"><span className="bs-tx-t"><CellView f={f} v={v} users={users} /></span><ImgChips files={imgs} busy={busy} onOpen={(at) => setImg({ rid: row.id, fid: f.id, at })} /></span>
                : f.type === 'rating' && !ro ? <Stars v={v} onChange={(n) => onSet(row.id, f.id, n)} /> : f.type === 'button' ? <ButtonCell f={f} r={row.original} /> : <CellView f={f} v={v} users={users} />}
            </td>; })}
          <td />
        </tr>)}
        {end < rows.length ? <tr aria-hidden="true"><td colSpan={cols} style={{ height: (rows.length - end) * RH, padding: 0, border: 0 }} /></tr> : null}
        {!rows.length && ro ? <tr><td colSpan={cols} className="bs-empty">没有记录</td></tr> : null}
      </tbody>
      {/* 「新增记录」贴在表格区域的底边：行多的时候不用一直拉到最后一行才看得到（用户 2026-12-10）；行少、没占满时还是紧跟在最后一行下面 */}
      {ro ? null : <tfoot><tr className="bs-addrow"><td colSpan={cols}><button type="button" className="btn ghost sm" onClick={addRow}><Icon name="plus" />新增记录</button></td></tr></tfoot>}
    </table>
    {ctx ? <Popover at={ctx.at} onClose={closeCtx} className="bs-ctx">
      {ro ? null : <>
        <CountItem icon="up" text={BT.insAbove} max={MAX_ROWS} onRun={(n) => { onInsertRecs(ctx.rid, false, n); closeCtx(); }} />
        <CountItem icon="arrowdown" text={BT.insBelow} max={MAX_ROWS} onRun={(n) => { onInsertRecs(ctx.rid, true, n); closeCtx(); }} />
        {ctx.fid ? <><div className="dmenu-d" />
          <CountItem icon="arrowleft" text={BT.insLeft} max={MAX_COLS} onRun={(n) => { onInsertFields(ctx.fid!, false, n); closeCtx(); }} />
          <CountItem icon="arrow" text={BT.insRight} max={MAX_COLS} onRun={(n) => { onInsertFields(ctx.fid!, true, n); closeCtx(); }} /></> : null}
        <div className="dmenu-d" /></>}
      <MenuItem icon="file" label={BT.openRec} onClick={() => { onOpen(ctx.rid); closeCtx(); }} />
      {ro ? null : <MenuItem icon="trash" label={BT.delRec} crit onClick={() => { setDel(ctx.rid); closeCtx(); }} />}
    </Popover> : null}
    {del ? <Confirm title={BT.delRec} text={BT.delRecAsk} ok={BT.del} danger onOk={() => onDelete(del)} onClose={() => setDel(null)} /> : null}
    {pick && pickField && pickRec ? (pickField.type === 'attach'
      ? <AttachPop v={pickRec.v[pickField.id]} at={pick.at} ro={ro} onChange={(v) => onSet(pick.rid, pick.fid, v)} onClose={closePick} />
      : <Picker f={pickField} v={pickRec.v[pickField.id]} users={users} at={pick.at} onChange={(v) => onSet(pick.rid, pick.fid, v)} onClose={closePick} />) : null}
    {img && imgFiles.length ? <ImgView files={imgFiles} at={Math.min(img.at, imgFiles.length - 1)} onAt={(at) => setImg({ ...img, at })} onRemove={ro ? undefined : (id) => { onDelImg(img.rid, img.fid, id); setImg(null); }} onClose={() => setImg(null)} /> : null}
    {scan ? <ScanModal onCode={(code) => { onSet(scan.rid, scan.fid, code); setScan(null); }} onClose={() => setScan(null)} /> : null}
  </div>;
}
