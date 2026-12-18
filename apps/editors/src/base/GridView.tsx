/**
 * 表格视图：@tanstack/react-table 9 负责列模型（表头、按行取格子），格子直接可编辑，行按滚动位置只画看得见的那一段（几千行也不卡）。
 * 筛选 / 排序 / 隐藏字段不交给 react-table，而是在 model.ts 里按视图算好再喂进来，这样五种视图共用同一套逻辑。
 * 格子的操作照 Lark（2026-12-15）：点一下选中（放不下的内容原地展开成全文），再点一下 / 双击 / 回车 / 直接打字进入编辑，方向键挪动；
 * 行高四档，高的几档里字换行；行号和第一列冻结在左边。
 * 分组（2026-12-15）：组的标题也占一行、和记录一样高，所以还是按行号算滚动位置；收起哪些组只记在这里，不存进内容。底下一行是统计。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { constructTable, createColumnHelper, tableFeatures, type Table } from '@tanstack/react-table';
import { useSession } from '../shell/session';
import { Confirm, Icon, cx } from '../shell/ui';
import { AttachPop, ButtonCell, CellView, ImgChips, ImgView, MenuItem, Picker, Popover, ScanModal, Stars, pastedImages, uploadImgs } from './cells';
import { BT } from './i18n';
import { WT } from './i18n-wf';
import { FT, MIN_RH, STATS, clampRH, clampW, linesIn, rowHOf, hasFlow, fillOf, groupRows, statOf, statsFor, sortsOf, dateInput, dateStore, imgsOf, isAuto, isChoice, isEmpty, isListType, isNumeric, isUserType, locOf, locSet, textOf, val, type Content, type Field, type FileVal, type Rec, type Row, type Stat, type UserMap, type View } from './model';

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
const OVERSCAN = 12;
/** 右键一次最多插入几行、几列 */
const MAX_ROWS = 100, MAX_COLS = 20;

export interface GridProps {
  c: Content; view: View; recs: Rec[]; fields: Field[]; users: UserMap; ro: boolean;
  onSet: (rid: string, fid: string, v: unknown) => void;
  /** 文本格子里贴的图片：接在后面、按文件编号去掉 */
  onAddImgs: (rid: string, fid: string, files: FileVal[]) => void;
  onDelImg: (rid: string, fid: string, id: string) => void;
  onOpen: (rid: string, tab?: 'info' | 'flow') => void;
  /** 新增一条记录，返回编号 */
  onAdd: (preset?: Record<string, unknown>) => string;
  /** 底下一行的统计：这一列算什么；null 是不算 */
  onStat: (fid: string, s: Stat | null) => void;
  onFieldMenu: (f: Field, at: { x: number; y: number }) => void;
  onAddField: () => void;
  /** 拖表头的竖线调了列宽；null 是双击竖线、回到默认宽度 */
  onWidth: (fid: string, w: number | null) => void;
  /** 拖行号下边的横线调了行高（这个视图所有的行一样高）；null 是双击横线、回到菜单里选的那一档 */
  onRowH: (h: number | null) => void;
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

type Pos = { rid: string; fid: string };
/** 选中的格子展开看全文、多行输入框最多长到多高（再多就在里面滚） */
const MAX_FULL = 320;
/**
 * 展开的全文、多行输入框往哪边长：格子下面到表格底边（「新增记录」那一行上面）够用就往下；不够、上面又更宽敞时往上。
 * 返回方向和最多能有多高
 */
function roomFor(td: HTMLElement, box: HTMLElement): { up: boolean; max: number } {
  const t = td.getBoundingClientRect(), b = box.getBoundingClientRect();
  const head = box.querySelector('thead')?.getBoundingClientRect().height ?? 0, foot = box.querySelector('tfoot')?.getBoundingClientRect().height ?? 0;
  const below = b.top + box.clientHeight - foot - t.top - 4, above = t.bottom - b.top - head - 4;
  const up = below < 160 && above > below;
  return { up, max: Math.max(t.height, Math.min(MAX_FULL, up ? above : below)) };
}

/**
 * 选中的格子里内容放不下时，在原地展开成全文（照 Lark；用户 2026-12-15：「换行也没有，点击显示全文也没有」）：
 * 宽度还是这一列的宽度，字换行，比格子高就盖住下面几行。放得下的格子只有选中的蓝框，不展开。
 * sig 是内容和格子大小的摘要：变了重新量一次（不能每次渲染都量，量完要改状态）
 */
function FullCell({ box, sig, children }: { box: RefObject<HTMLDivElement | null>; sig: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ up: boolean; max: number } | null>(null);
  useLayoutEffect(() => {
    const td = ref.current?.parentElement, wrap = box.current; if (!td || !wrap) return;
    // 一行的格子看宽度，多行的看高度；带小图的文本，字是里面那一层在裁
    const clipped = [...td.querySelectorAll<HTMLElement>(':scope > .bs-cv, :scope > .bs-cv .bs-tx-t')].some((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    setAt(clipped ? roomFor(td, wrap) : null);
  }, [box, sig]);
  return <div ref={ref} className={cx('bs-full', at?.up && 'up')} hidden={!at} style={at ? { maxHeight: at.max } : undefined}>{at ? children : null}</div>;
}

type Box = HTMLTextAreaElement | HTMLInputElement;
/**
 * 格子里的输入框。选中一个能打字的格子时它就在了，只是看不见（ghost）：直接打字（包括输入法拼字）落在它里面，
 * 这时才亮出来、进入编辑，打的字换掉原来的内容；回车、双击、再点一下进入编辑时带上原来的内容、光标在最后。
 * 不能等看到按键再建输入框：输入法拼字的第一下会丢。
 * 文本是多行的（textarea，跟着内容长高）：Enter 完成，Shift+Enter（或 Alt / Ctrl+Enter）换行；别的类型还是一行
 */
function CellEditor({ f, v, editing, box, pad, onStart, onCommit, onCancel, onTab, onImgs }: {
  f: Field; v: unknown; editing: boolean; box: RefObject<HTMLDivElement | null>; pad?: number;
  onStart: () => void; onCommit: (raw: string, changed: boolean) => void; onCancel: () => void; onTab: (back: boolean) => void; onImgs?: (files: File[]) => void }) {
  const ref = useRef<Box | null>(null);
  /** 是打字打出来的编辑（不带原来的内容）；first 是进入编辑时格子里原来的字，用来判断改没改 */
  const typedIn = useRef(false), first = useRef('');
  const area = f.type === 'text';
  const fit = () => { const el = ref.current; if (!el || !area) return; el.style.height = 'auto'; el.style.height = el.scrollHeight + 4 + 'px'; };
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    if (editing) {
      first.current = f.type === 'date' ? dateInput(f, v) : f.type === 'location' ? (typeof v === 'string' ? v : locOf(v)?.addr ?? '') : v == null ? '' : String(v);
      if (!typedIn.current) { el.value = first.current; try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* 数字、日期的输入框不能设光标位置 */ } }
      if (area) { const td = el.parentElement, wrap = box.current; if (td && wrap) { const r = roomFor(td, wrap); el.classList.toggle('up', r.up); el.style.maxHeight = r.max + 'px'; } fit(); }
    } else { el.value = ''; typedIn.current = false; el.style.height = ''; el.style.maxHeight = ''; el.classList.remove('up'); }
    // 焦点在别处（比如筛选条件的输入框）时不抢：这一行可能只是因为筛选、滚动才重新画出来
    const a = document.activeElement;
    if (!a || a === document.body || box.current?.contains(a)) el.focus({ preventScroll: true });
    // 只在进出编辑时做：值和字段变了不重来，不然正在打的字会被换掉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const start = () => { if (!editing) { typedIn.current = true; onStart(); } };
  const done = (el: Box) => onCommit(el.value, el.value !== first.current);
  const key = (e: React.KeyboardEvent<Box>) => {
    // 没在改：方向键、回车、删除交给表格；输入法拼字时的回车是选字，不是完成
    if (!editing || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const el = e.currentTarget;
    if (e.key === 'Enter') {
      if (area && e.shiftKey) return;
      e.preventDefault();
      if (area && (e.altKey || e.ctrlKey || e.metaKey)) { el.setRangeText('\n', el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end'); fit(); return; }
      done(el);
    } else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    else if (e.key === 'Tab') { e.preventDefault(); done(el); onTab(e.shiftKey); }
  };
  const paste = onImgs ? (e: React.ClipboardEvent<Box>) => { const files = pastedImages(e.clipboardData); if (files.length) { e.preventDefault(); onImgs(files); } } : undefined;
  const cls = cx('bs-cellin', area && 'area', !editing && 'ghost'), style = pad && editing ? { paddingRight: pad } : undefined;
  const input = () => { if (editing) fit(); else start(); };
  const blur = (e: React.FocusEvent<Box>) => { if (editing) done(e.currentTarget); };
  return area
    ? <textarea ref={ref as RefObject<HTMLTextAreaElement>} className={cls} style={style} rows={1} title={editing ? BT.newlineTip : undefined} onInput={input} onCompositionStart={start} onBlur={blur} onKeyDown={key} onPaste={paste} />
    : <input ref={ref as RefObject<HTMLInputElement>} className={cls} style={style} step="any" onInput={input} onCompositionStart={start} onBlur={blur} onKeyDown={key}
      type={isNumeric(f.type) ? 'number' : f.type === 'date' ? (f.time ? 'datetime-local' : 'date') : f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : 'text'} />;
}

export function GridView({ c, view, recs, fields, users, ro, onSet, onAddImgs, onDelImg, onOpen, onAdd, onFieldMenu, onAddField, onWidth, onRowH, onInsertRecs, onInsertFields, onDelete, onStat }: GridProps) {
  const s = useSession();
  const columns = useMemo(() => helper.columns(fields.map((f) => helper.accessor((r: Rec) => val(f, r), { id: f.id, header: f.name }))), [fields]);
  // 只用 react-table 的列模型（列定义、表头分组、按行取格子），实例随列和数据重建；为什么不用 useTable 见 staticBindings 的注释
  const table = useMemo(() => constructTable({ features: { ...features, coreReactivityFeature: staticBindings() }, columns, data: recs, getRowId: (r) => r.id }), [columns, recs]);
  const byId = useMemo(() => new Map(c.fields.map((f) => [f.id, f])), [c.fields]);
  /**
   * 选中的格子（蓝框；放不下的内容在原地展开）和正在改的格子。照 Lark：点一下是选中，再点一下、双击、回车或者直接打字才进入编辑；
   * 正在改的一定是选中的那个。只读的人也能选中、看全文、复制
   */
  const [sel, setSel] = useState<Pos | null>(null);
  const [edit, setEdit] = useState<Pos | null>(null);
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
  /** 刚加的记录：画出来以后滚到它那里（分组、排序以后不一定在最下面） */
  const pending = useRef<string | null>(null);
  /**
   * 行高：正在拖的 → 这个视图拖过的（rowPx）→ 选的那一档（没选过是最矮的）。所有的行一样高，按行号算滚动位置的办法不变。
   * 拖的是第几行（anchor）记下来：上面的行也跟着变高，要把滚动位置跟着挪，被拖的那一行的上沿才留在原地、下沿跟着鼠标走
   */
  const [rz, setRz] = useState<{ h: number; li: number; off: number } | null>(null);
  const RH = rz?.h ?? rowHOf(view).h, LINES = rz ? linesIn(rz.h) : rowHOf(view).lines;
  // 放得下两行字才按「高的行」排（字靠上、换行）；只比最矮高一点的还是一行字、上下居中，不然头像、标签会被裁掉一截
  const tall = LINES > 1;
  /** 拖行高的时候该在的滚动位置（滚动事件还没到、状态里的还是旧的那一下也按它画，不然会闪一下空白） */
  const anchorTop = rz ? Math.max(0, rz.li * rz.h - rz.off) : null;
  useLayoutEffect(() => { const el = wrap.current; if (el && anchorTop != null && Math.abs(el.scrollTop - anchorTop) > 0.5) el.scrollTop = anchorTop; }, [anchorTop]);
  /** 手指点的屏幕上不放那个看不见的输入框：它一拿到焦点就会把键盘弹出来；要改就再点一下 */
  const touch = useMemo(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, []);

  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setVh(el.clientHeight)); ro.observe(el); setVh(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const onScroll = useCallback(() => { const el = wrap.current; if (el) setScrollTop(el.scrollTop); }, []);
  useEffect(() => { const id = pending.current; if (!id || !wrap.current) return; const i = rows.findIndex((x) => x.id === id); if (i < 0) return; pending.current = null; reveal(i, 0); });
  // 只读、或者字段被删掉 / 换了类型时收起编辑状态
  useEffect(() => { if (ro) { setEdit(null); setPick(null); } }, [ro]);
  // 选中的格子里没有输入框（选项、人员这类，或者只读）时焦点放在表格上，方向键、复制才收得到；弹出的面板关掉以后也放回来
  useEffect(() => { if (!sel || pick || scan) return; const a = document.activeElement; if (!a || a === document.body) wrap.current?.focus({ preventScroll: true }); }, [sel, edit, pick, scan]);

  const all = table.getRowModel().rows;
  /** 收起来的组（groupRows 给的 key） */
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const grouped = !!view.groups?.length;
  // 画出来的每一行：组的标题或者一条记录。n 是这条记录的行号（收起来的组里的也算数，展开收起号不变）
  const lines = useMemo<Row[]>(() => groupRows(c, recs, view.groups, users, closed), [c, recs, view.groups, users, closed]);
  const rowById = useMemo(() => new Map(all.map((x) => [x.id, x])), [all]);
  /** 看得见的记录，按画出来的先后：方向键、底下的统计、全选这些用它 */
  const rows = useMemo(() => lines.flatMap((l) => { const x = 'r' in l ? rowById.get(l.r.id) : undefined; return x ? [x] : []; }), [lines, rowById]);
  const lineOf = (rid: string) => lines.findIndex((l) => 'r' in l && l.r.id === rid);
  const toggleGroup = (key: string) => setClosed((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const foldAll = (on: boolean) => setClosed(on ? new Set(groupRows(c, recs, view.groups, users, new Set()).flatMap((l) => ('g' in l && l.g.level === 0 ? [l.g.key] : []))) : new Set());
  /** 在一组里加记录：这一组（连同外面几层）的值先填好；系统字段、公式这类填不了的跳过 */
  const addIn = (li: number) => {
    const preset: Record<string, unknown> = {}; let level = Infinity;
    for (let i = li; i >= 0 && level > 0; i--) { const l = lines[i]; if ('g' in l && l.g.level < level) { level = l.g.level; if (!isAuto(l.g.f.type) && l.g.v !== '') preset[l.g.f.id] = l.g.v; } }
    pending.current = onAdd(preset);
  };
  const [statAt, setStatAt] = useState<{ f: Field; x: number; y: number } | null>(null);
  const stats = useMemo(() => new Map(fields.flatMap((f) => { const k = view.stats?.[f.id]; return k && statsFor(f).includes(k) ? [[f.id, statOf(f, recs, k, users)] as const] : []; })), [fields, recs, users, view.stats]);
  const top = anchorTop ?? scrollTop, start = Math.max(0, Math.floor(top / RH) - OVERSCAN), end = Math.min(lines.length, Math.ceil((top + vh) / RH) + OVERSCAN);
  // 行号列按位数加宽，几千行时 4 位数字也放得下
  const nw = Math.max(44, 18 + String(all.length).length * 8);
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
  /**
   * 按住行号下边的横线拖：所有的行跟着一起变高变矮，松手存进视图（用户 2026-12-18：「多维表格需要支持拖动行高」）。
   * li 是这一行在画出来的行里排第几（组的标题也算一行）。只读的人也能拖，只是不保存
   */
  const startRowResize = (e: React.PointerEvent<HTMLElement>, li: number) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget, box = wrap.current, y0 = e.clientY, h0 = RH; if (!box) return;
    const off = li * h0 - box.scrollTop;
    let h = h0;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { h = clampRH(h0 + ev.clientY - y0); setRz({ h, li, off }); };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); setRz(null); if (h !== h0) onRowH(h); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    setRz({ h, li, off });
  };
  /** 在一行上点右键：正在打字的输入框里留给浏览器自己的菜单（粘贴、拼写） */
  const rowMenu = (e: React.MouseEvent, rid: string, fid?: string) => {
    if ((e.target as Element | null)?.closest?.('.bs-cellin')) return;
    e.preventDefault(); setEdit(null); setPick(null); if (fid) setSel({ rid, fid }); setCtx({ rid, fid, at: { x: e.clientX, y: e.clientY } });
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
  /** 能直接在格子里打字的类型 */
  const typed = (f: Field) => !isAuto(f.type) && !isChoice(f.type) && !isListType(f.type) && !['user', 'check', 'rating', 'attach', 'button', 'sign'].includes(f.type) && !(f.type === 'barcode' && f.scan);
  /**
   * 「打开」一个格子：能打字的进入编辑，选项 / 人员 / 附件这类弹出面板（贴着格子的下沿），复选框直接切换。
   * 点格子、选中以后按回车都走这里；r 是格子在窗口里的位置
   */
  const openCell = (rid: string, f: Field, v: unknown, r: DOMRect) => {
    // 附件只读时也能点开看、下载；评分的星星自己接点击；系统字段不能改
    if (f.type === 'attach') { if (ro && !(Array.isArray(v) && v.length)) return; setEdit(null); setPick({ rid, fid: f.id, at: { x: r.left, y: r.bottom + 2 } }); return; }
    // 签字要画板：打开这条记录的弹窗去签（只读时也能点开看是谁签的）
    if (f.type === 'sign') { onOpen(rid); return; }
    // 设了规矩的流程：打开右侧面板的「流程」页，要填什么、谁来完成都在那儿；没设规矩的还是点开选
    if (hasFlow(f)) { onOpen(rid, 'flow'); return; }
    if (ro || isAuto(f.type) || f.type === 'rating' || f.type === 'button') return;
    if (f.type === 'check') { onSet(rid, f.id, !v); return; }
    if (isChoice(f.type) || isListType(f.type) || isUserType(f.type)) { setEdit(null); setPick({ rid, fid: f.id, at: { x: r.left, y: r.bottom + 2 } }); return; }
    if (f.type === 'barcode' && f.scan) { setEdit(null); setPick(null); setScan({ rid, fid: f.id }); return; }
    setPick(null); setEdit({ rid, fid: f.id });
  };
  const clickCell = (e: React.MouseEvent<HTMLTableCellElement>, rid: string, f: Field, v: unknown) => {
    // 点在正在打字的输入框里：只是放光标
    if ((e.target as Element).closest('.bs-cellin')) return;
    const same = sel?.rid === rid && sel.fid === f.id;
    setSel({ rid, fid: f.id });
    // 选项、人员、复选框这类一点就开（和原来一样）；能打字的先选中，已经选中的再点一下（或者双击）才进入编辑
    if (ro || !typed(f)) { if (edit) setEdit(null); openCell(rid, f, v, e.currentTarget.getBoundingClientRect()); return; }
    // 在展开的全文里拖着选了几个字：是要复制，不进入编辑
    if (same && !window.getSelection()?.isCollapsed) return;
    setPick(null);
    if (same || e.detail > 1) setEdit({ rid, fid: f.id }); else if (edit) setEdit(null);
  };
  const addRow = () => { const id = onAdd(); const f = fields.find((x) => x.type === 'text') ?? fields.find(typed); pending.current = id; if (f) { setSel({ rid: id, fid: f.id }); setEdit({ rid: id, fid: f.id }); } };

  /** 把第 r 行、第 c 个字段的格子滚进看得见的地方：上面让开表头，下面让开「新增记录」，左边让开冻结的行号和第一列 */
  const reveal = (r: number, c: number) => {
    const el = wrap.current; if (!el) return;
    const head = el.querySelector('thead')?.getBoundingClientRect().height ?? 0, foot = el.querySelector('tfoot')?.getBoundingClientRect().height ?? 0;
    const at = lineOf(rows[r].id), top = at * RH, bottom = top + RH + head + foot;
    if (top < el.scrollTop) el.scrollTop = top; else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    if (c === 0) return;
    const frozen = nw + (matchMedia('(max-width: 600px)').matches ? 0 : wOf(fields[0])), left = nw + fields.slice(0, c).reduce((x, f) => x + wOf(f), 0), right = left + wOf(fields[c]);
    if (left - frozen < el.scrollLeft) el.scrollLeft = left - frozen; else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  };
  /** 选中往旁边挪：dr、dc 是挪几行、几列，到边上就停住 */
  const move = (dr: number, dc: number) => {
    if (!sel) return;
    const ri = rows.findIndex((x) => x.id === sel.rid), fi = fields.findIndex((x) => x.id === sel.fid); if (ri < 0 || fi < 0) return;
    const r = Math.max(0, Math.min(rows.length - 1, ri + dr)), c = Math.max(0, Math.min(fields.length - 1, fi + dc));
    setEdit(null); setPick(null); setSel({ rid: rows[r].id, fid: fields[c].id }); reveal(r, c);
  };
  /** 按键是不是给表格的：焦点在表格上，或者在选中格子那个看不见的输入框里（弹出的菜单、面板里的按键也会冒到这里，不算） */
  const mine = (e: React.SyntheticEvent) => { const t = e.target as HTMLElement; return t === wrap.current || (wrap.current?.contains(t) && t.classList.contains('bs-cellin')); };
  /** 选中了格子、没在改的时候：方向键和 Tab 挪动，回车 / F2 打开，Delete / Backspace 清空，Esc 取消选中。打字不在这里，落在看不见的输入框里 */
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!sel || edit || pick || ctx || scan || img || del || !mine(e) || e.nativeEvent.isComposing) return;
    const row = rows.find((x) => x.id === sel.rid), f = byId.get(sel.fid); if (!row || !f) return;
    const far = e.ctrlKey || e.metaKey ? 1e6 : 1, v = val(f, row.original);
    switch (e.key) {
      case 'ArrowUp': move(-far, 0); break;
      case 'ArrowDown': move(far, 0); break;
      case 'ArrowLeft': move(0, -far); break;
      case 'ArrowRight': move(0, far); break;
      case 'Tab': move(0, e.shiftKey ? -1 : 1); break;
      case 'Enter': case 'F2': { const td = wrap.current?.querySelector('td.sel'); if (td) openCell(row.id, f, v, td.getBoundingClientRect()); break; }
      case 'Delete': case 'Backspace':
        if (ro || isAuto(f.type) || isEmpty(v)) break;
        if (typed(f)) commitText(row.id, f, '', v); else if (f.type === 'select' || f.type === 'user') onSet(row.id, f.id, ''); else if (f.type === 'multi') onSet(row.id, f.id, []); else if (f.type === 'check') onSet(row.id, f.id, false);
        break;
      case 'Escape': setSel(null); break;
      default: return;
    }
    e.preventDefault();
  };
  /**
   * 选中了格子按复制：复制这个格子显示的文字（在展开的全文里拖着选了字的，照浏览器的来）。
   * 要挂在 document 上：焦点在表格上（不在输入框里）又没选中文字时，浏览器把复制事件发给 body，不经过表格
   */
  const copyText = useRef<() => string | null>(() => null);
  copyText.current = () => {
    const a = document.activeElement, row = sel && rows.find((x) => x.id === sel.rid), f = sel && byId.get(sel.fid);
    if (!row || !f || edit || !(a === wrap.current || (wrap.current?.contains(a) && a?.classList.contains('bs-cellin'))) || !window.getSelection()?.isCollapsed) return null;
    return textOf(f, val(f, row.original), users);
  };
  useEffect(() => {
    const copy = (e: ClipboardEvent) => { const t = copyText.current(); if (t == null || !e.clipboardData) return; e.clipboardData.setData('text/plain', t); e.preventDefault(); };
    document.addEventListener('copy', copy);
    return () => document.removeEventListener('copy', copy);
  }, []);
  const pickField = pick ? byId.get(pick.fid) : undefined, pickRec = pick ? recs.find((r) => r.id === pick.rid) : undefined;
  const closePick = useCallback(() => setPick(null), []);
  const imgRec = img ? recs.find((r) => r.id === img.rid) : undefined, imgField = img ? byId.get(img.fid) : undefined;
  const imgFiles = imgRec && imgField ? imgsOf(imgField, imgRec) : [];

  return <div ref={wrap} className="bs-wrap" tabIndex={0} onScroll={onScroll} onKeyDown={onKey}
    // 点在格子以外（表头、空白处）取消选中；弹出的面板画在别处，但点击也会冒到这里，不算
    onMouseDown={(e) => { const t = e.target as Element; if (wrap.current?.contains(t) && !t.closest('td.bs-cell')) setSel(null); }}>
    <table className={cx('bs-grid', !ro && 'editable', tall && 'tall', rz && 'rzr')} style={{ width: total, ...(RH > MIN_RH ? { '--bs-rh': RH + 'px', '--bs-lines': LINES } : {}) } as CSSProperties}>
      <colgroup><col style={{ width: nw }} />{fields.map((f) => <col key={f.id} style={{ width: wOf(f) }} />)}<col /></colgroup>
      <thead>{table.getHeaderGroups().map((g) => <tr key={g.id}><th className="bs-n fz" style={{ left: 0 }}>#</th>
        {g.headers.map((h, hi) => { const f = byId.get(h.column.id)!; const s = sortsOf(view).find((x) => x.fid === f.id)?.dir ?? null; return <th key={h.id} className={hi === 0 ? 'fz' : undefined} style={hi === 0 ? { left: nw } : undefined} title={`${f.name}（${FT[f.type][1]}）`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onFieldMenu(f, { x: r.left, y: r.bottom + 2 }); }} onContextMenu={(e) => { e.preventDefault(); onFieldMenu(f, { x: e.clientX, y: e.clientY }); }}>
          <span className="bs-th"><Icon name={FT[f.type][0]} /><b>{h.isPlaceholder ? null : String(h.column.columnDef.header ?? f.name)}</b>{s ? <Icon className="bs-sort" name={s === 'asc' ? 'up' : 'down'} /> : null}</span>
          <i className={cx('bs-rz', drag?.fid === f.id && 'on')} role="separator" aria-orientation="vertical" title={BT.resizeTip} onPointerDown={(e) => startResize(e, f)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); onWidth(f.id, null); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }} /></th>; })}
        <th className="bs-addf">{ro ? null : <button type="button" className="btn ghost sm icon-only" onClick={onAddField} aria-label="添加字段" title="添加字段"><Icon name="plus" /></button>}</th></tr>)}</thead>
      <tbody>
        {start > 0 ? <tr aria-hidden="true"><td colSpan={cols} style={{ height: start * RH, padding: 0, border: 0 }} /></tr> : null}
        {lines.slice(start, end).map((line, i) => {
          if ('g' in line) return <tr key={line.g.key} className={cx('bs-grow', 'l' + line.g.level)}><td colSpan={cols}><div className="bs-gh" style={{ paddingLeft: 8 + line.g.level * 20 }}>
            <button type="button" className="bs-gt" aria-expanded={!closed.has(line.g.key)} onClick={() => toggleGroup(line.g.key)}><Icon name={closed.has(line.g.key) ? 'chevron' : 'down'} /><span className="muted">{line.g.f.name}</span>{line.g.v === '' ? <b>{WT.none}</b> : <span className="bs-cv"><CellView f={line.g.f} v={line.g.v} users={users} /></span>}<i>{line.g.n}</i></button>
            {ro ? null : <button type="button" className="btn ghost sm icon-only bs-gadd" onClick={() => addIn(start + i)} aria-label={WT.addInGroup} title={WT.addInGroup}><Icon name="plus" /></button>}</div></td></tr>;
          const row = rowById.get(line.r.id); if (!row) return null;
          const fill = view.fills?.length ? fillOf(c, view, row.original, users) : null;
          return <tr key={row.id} className={cx('bs-row', ctx?.rid === row.id && 'ctx', fill?.row && 'fill f-' + fill.row)}>
          <td className="bs-n click fz" style={{ left: 0 }} title={BT.openRec} onClick={() => onOpen(row.id)} onContextMenu={(e) => rowMenu(e, row.id)}>{line.n}
            <i className={cx('bs-rzr', rz?.li === start + i && 'on')} role="separator" aria-orientation="horizontal" title={BT.rowResizeTip} onPointerDown={(e) => startRowResize(e, start + i)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); onRowH(null); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }} /></td>
          {row.getAllCells().map((cell, ci) => { const f = byId.get(cell.column.id)!, v = cell.getValue();
            const selected = sel?.rid === row.id && sel.fid === f.id, editing = selected && edit?.rid === row.id && edit.fid === f.id;
            // 输入框在不在：正在改的时候一定在；选中没在改时，能打字的格子里放一个看不见的（日期的输入框一打字就乱填，不放；手指点的屏幕也不放）
            const boxed = selected && !ro && typed(f) && (editing || (f.type !== 'date' && !touch));
            // 文本格子里贴的图片：字后面跟小图；正在改字时小图浮在输入框右边（只是看得到，点不到，免得一点就把输入框收了）
            const imgs = f.type === 'text' ? imgsOf(f, row.original) : [], busy = f.type === 'text' ? sending[row.id + ':' + f.id] ?? 0 : 0, pics = imgs.length > 0 || busy > 0;
            const body = pics ? <span className="bs-tx"><span className="bs-tx-t"><CellView f={f} v={v} users={users} /></span><ImgChips files={imgs} busy={busy} onOpen={(at) => setImg({ rid: row.id, fid: f.id, at })} /></span>
              : f.type === 'rating' && !ro ? <Stars v={v} onChange={(n) => onSet(row.id, f.id, n)} /> : f.type === 'button' ? <ButtonCell f={f} r={row.original} /> : <CellView f={f} v={v} users={users} />;
            return <td key={cell.id} className={cx('bs-cell', isNumeric(f.type) && f.type !== 'rating' && f.type !== 'progress' && 'num', isAuto(f.type) && 'auto', selected && 'sel', editing && 'editing', ci === 0 && 'fz', fill?.cells?.[f.id] && 'fill f-' + fill.cells[f.id], f.type === 'stage' && 'stg')} style={ci === 0 ? { left: nw } : undefined}
              onClick={(e) => clickCell(e, row.id, f, v)} onContextMenu={(e) => rowMenu(e, row.id, f.id)}>
              <div className="bs-cv">{body}</div>
              {boxed ? <CellEditor f={f} v={v} editing={editing} box={wrap} pad={pics ? 16 + Math.min(imgs.length, 3) * 28 + (imgs.length > 3 ? 24 : 0) + (busy ? 18 : 0) : undefined}
                onStart={() => setEdit({ rid: row.id, fid: f.id })} onCommit={(raw, changed) => { if (changed) commitText(row.id, f, raw, v); else setEdit(null); }} onCancel={() => setEdit(null)} onTab={(back) => move(0, back ? -1 : 1)}
                onImgs={f.type === 'text' ? (files) => void pasteImgs(row.id, f.id, files) : undefined} /> : null}
              {editing && pics ? <span className="bs-cellimgs"><ImgChips files={imgs} busy={busy} /></span> : null}
              {selected && !editing ? <FullCell box={wrap} sig={`${RH}|${wOf(f)}|${imgs.length}|${busy}|${typeof v === 'string' ? v : JSON.stringify(v ?? '')}`}>{body}</FullCell> : null}
              {/* 第一列上的「打开记录」：鼠标移到这一行才出来（照 Lark）；行号也能点开 */}
              {ci === 0 && !editing ? <button type="button" className="bs-open" title={BT.openRec} aria-label={BT.openRec} tabIndex={-1} onClick={(e) => { e.stopPropagation(); onOpen(row.id); }}><Icon name="expand" /></button> : null}
            </td>; })}
          <td />
        </tr>; })}
        {end < lines.length ? <tr aria-hidden="true"><td colSpan={cols} style={{ height: (lines.length - end) * RH, padding: 0, border: 0 }} /></tr> : null}
        {!lines.length && ro ? <tr><td colSpan={cols} className="bs-empty">没有记录</td></tr> : null}
      </tbody>
      {/* 「新增记录」贴在表格区域的底边：行多的时候不用一直拉到最后一行才看得到（用户 2026-12-10）；行少、没占满时还是紧跟在最后一行下面 */}
      <tfoot>
        {ro ? null : <tr className="bs-addrow"><td colSpan={cols}><button type="button" className="btn ghost sm" onClick={addRow}><Icon name="plus" />{WT.addRec}</button>{grouped ? <><button type="button" className="btn ghost sm" onClick={() => foldAll(closed.size === 0)}><Icon name={closed.size ? 'down' : 'chevron'} />{closed.size ? WT.expandAll : WT.collapseAll}</button></> : null}</td></tr>}
        {/* 统计（照 Lark 最底下那行）：第一列写有几条记录，每一列点开选算什么；只读的人也能选，只是不保存 */}
        <tr className="bs-stats"><td className="bs-n fz" style={{ left: 0 }} />
          {fields.map((f, i) => { const k = view.stats?.[f.id], v = stats.get(f.id), can = statsFor(f).length > 0; return <td key={f.id} className={i === 0 ? 'fz' : undefined} style={i === 0 ? { left: nw } : undefined}>
            <button type="button" disabled={!can} className={cx(v !== undefined && 'on')} title={can ? WT.statTip : undefined} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setStatAt({ f, x: r.left, y: r.top }); }}>{v !== undefined && k ? <><span>{WT.stat[k]}</span><b>{v || '—'}</b></> : i === 0 ? <span>{WT.recN(recs.length)}</span> : <span className="hint">{can ? WT.statTip : ''}</span>}</button></td>; })}<td /></tr>
      </tfoot>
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
    {statAt ? <Popover at={{ x: statAt.x, y: statAt.y }} onClose={() => setStatAt(null)} width={180}>
      <MenuItem label={WT.statNone} on={!view.stats?.[statAt.f.id]} onClick={() => { onStat(statAt.f.id, null); setStatAt(null); }} />
      {STATS.filter((k) => statsFor(statAt.f).includes(k)).map((k) => <MenuItem key={k} label={WT.stat[k]} on={view.stats?.[statAt.f.id] === k} onClick={() => { onStat(statAt.f.id, k); setStatAt(null); }} />)}
    </Popover> : null}
    {del ? <Confirm title={BT.delRec} text={BT.delRecAsk} ok={BT.del} danger onOk={() => onDelete(del)} onClose={() => setDel(null)} /> : null}
    {pick && pickField && pickRec ? (pickField.type === 'attach'
      ? <AttachPop v={pickRec.v[pickField.id]} at={pick.at} ro={ro} onChange={(v) => onSet(pick.rid, pick.fid, v)} onClose={closePick} />
      : <Picker f={pickField} v={pickRec.v[pickField.id]} users={users} at={pick.at} onChange={(v) => onSet(pick.rid, pick.fid, v)} onClose={closePick} />) : null}
    {img && imgFiles.length ? <ImgView files={imgFiles} at={Math.min(img.at, imgFiles.length - 1)} onAt={(at) => setImg({ ...img, at })} onRemove={ro ? undefined : (id) => { onDelImg(img.rid, img.fid, id); setImg(null); }} onClose={() => setImg(null)} /> : null}
    {scan ? <ScanModal onCode={(code) => { onSet(scan.rid, scan.fid, code); setScan(null); }} onClose={() => setScan(null)} /> : null}
  </div>;
}
