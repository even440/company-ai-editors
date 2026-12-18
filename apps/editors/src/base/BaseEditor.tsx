/**
 * 多维表格编辑器：数据表页签 → 视图页签 → 工具栏 → 筛选条 → 当前视图。
 * 整份内容（几张数据表）放在一个 state 里，每次改动产生新对象、过一遍 recompute（清关联、算公式和查找引用）再 markDirty；
 * 视图里的筛选 / 排序 / 隐藏也在内容里，所以切回来还在。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatGroup, FlowRow, Session } from '@cai/bridge';
import { listSep } from '../shell/i18n';
import { useHost, useTheme } from '../shell/session';
import { Confirm, Icon, Toaster, Toolbar, TT, cx, toast } from '../shell/ui';
import * as B from './book';
import { BaseCtx, MenuItem, Popover } from './cells';
import { exportXlsx } from './export';
import { GridView } from './GridView';
import { FillPanel, FilterBar, LevelsPanel } from './conds';
import './icons';
import { BT } from './i18n';
import { WT } from './i18n-wf';
import { LarkError, convertLark, readLark, type ImportNotes } from './lark';
import { FieldModal, FieldsModal, ImportResultModal, TableModal, ViewModal, type FieldSpec } from './modals';
import * as M from './model';
import { PickList, fieldItem } from './pickers';
import { RecordPanel, type RecTab } from './record';
import { CalendarView, FormView, GalleryView, KanbanView } from './views';
import { FlowsView } from './flows';
import './style.css';

type ModalState = null | { kind: 'field'; field?: M.Field; at?: number } | { kind: 'fields' } | { kind: 'view'; view?: M.View } | { kind: 'delView'; view: M.View } | { kind: 'delField'; field: M.Field }
  | { kind: 'table'; table?: B.Table } | { kind: 'delTable'; table: B.Table };
type Pt = { x: number; y: number };
type MenuState = null | { kind: 'field'; f: M.Field; at: Pt } | { kind: 'view'; v: M.View; at: Pt } | { kind: 'table'; t: B.Table; at: Pt } | { kind: 'rowh' | 'sort' | 'group' | 'fill' | 'kgroup'; at: Pt };
const stripHtml = (h: string) => { const d = document.createElement('div'); d.innerHTML = h; return d.textContent ?? ''; };

export function BaseEditor({ session: s }: { session: Session }) {
  const theme = useTheme();
  const [book, setBook] = useState(() => B.recompute(B.normalizeBook(s.doc.content), new Map()));
  const ref = useRef(book);
  const [users, setUsers] = useState<M.UserMap>(() => new Map());
  const usersRef = useRef(users);
  const [groups, setGroups] = useState<ChatGroup[]>([]);
  /** 内容里有没有群组字段、发到群的按钮变了，群名单要重新取（别人填的、自己不在的群也要有名字） */
  const groupIds = useRef('');
  const [hostRo, setHostRo] = useState(false);
  const ro = s.readonly || hostRo, roRef = useRef(ro); roRef.current = ro;
  /** 当前的数据表、当前的视图 */
  const [tid, setTid] = useState(book.tables[0].id);
  const content = B.tableOf(book, tid) ?? book.tables[0];
  const tidRef = useRef(content.id); tidRef.current = content.id;
  const [curId, setCurId] = useState(content.views[0].id);
  const view = content.views.find((v) => v.id === curId) ?? content.views[0];
  const [title, setTitle] = useState(s.doc.title);
  const [filterOn, setFilterOn] = useState(() => M.activeFilters(view).length > 0);
  const [modal, setModal] = useState<ModalState>(null);
  /** 右侧打开着的那条记录、看的是哪一页（翻上一条 / 下一条时页不变） */
  const [side, setSide] = useState<string | null>(null), [tab, setTab] = useState<RecTab>('info');
  /** 工作流：名单（null 是宿主不支持）、是不是正开着工作流那一页 */
  const [flows, setFlows] = useState<FlowRow[] | null>([]), [flowsOn, setFlowsOn] = useState(false);
  /** 导入：正在读文件时的提示、导入完的说明 */
  const [busy, setBusy] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportNotes | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  /** 当前这张表的最新样子（回调里用，不等重画） */
  const cur = () => B.tableOf(ref.current, tidRef.current) ?? ref.current.tables[0];

  // 通讯录、群名单到了以后重算一遍（公式里可能用到人名），只是显示，不算改动
  useEffect(() => {
    s.client.directory().then((r) => { const m = new Map(r.users.map((u) => [u.id, u])); usersRef.current = m; setUsers(m); const next = B.recompute(ref.current, m); ref.current = next; setBook(next); }).catch(() => { /* 没有通讯录就只显示编号 */ });
  }, [s]);
  const loadGroups = useCallback(() => { s.client.groups().then((r) => { const m = new Map(r.groups.map((g) => [g.id, g.name])); M.setResolvers({ group: (id) => m.get(id) ?? null }); setGroups(r.groups); }).catch(() => { /* 没有群名单就只显示编号 */ }); }, [s]);
  useEffect(loadGroups, [loadGroups]);
  const loadFlows = useCallback(() => s.client.flows().then((r) => setFlows(r ? r.flows : null)), [s]);
  useEffect(() => { loadFlows().catch(() => { /* 打开工作流那一页时会再取、再报错 */ }); }, [loadFlows]);

  /** 所有改动都走这里：只读时只改界面不保存 */
  const commitBook = useCallback((fn: (b: B.Book) => B.Book) => {
    const next = B.recompute(fn(ref.current), usersRef.current); ref.current = next; setBook(next);
    if (!roRef.current) s.markDirty(() => ({ content: B.serialize(ref.current), plain: B.plainOfBook(ref.current, usersRef.current) }));
  }, [s]);
  /** 只改当前这张表 */
  const commit = useCallback((fn: (c: B.Table) => M.Content) => commitBook((b) => B.patchTable(b, tidRef.current, fn)), [commitBook]);
  const patchView = useCallback((id: string, patch: Partial<M.View>) => commit((c) => ({ ...c, views: c.views.map((v) => (v.id === id ? { ...v, ...patch } : v)) })), [commit]);

  /* ---------- 别人保存了：合并进来换上（会话的 live）。别人删了正在看的表 / 视图时，上面的取法会退回第一张 ---------- */
  useEffect(() => {
    s.live({
      snapshot: () => ({ content: B.serialize(ref.current), plain: B.plainOfBook(ref.current, usersRef.current) }),
      apply: (c) => { const next = B.recompute(B.normalizeBook(c), usersRef.current); ref.current = next; setBook(next); },
      // 表格里正打开着一个格子的输入框：等它收起来（换内容时行可能按排序、筛选挪位置）。
      // 只是选中格子时焦点在那个看不见的输入框（.ghost）里，那不算，不然只要选着一个格子别人的改动就一直进不来
      busy: () => { const a = document.activeElement; return !!a?.classList.contains('bs-cellin') && !a.classList.contains('ghost'); },
    });
  }, [s]);

  /* ---------- 导入 Lark 导出的 .base（平台按扩展名建好这份内容、带着源文件，打开时在这里转换） ---------- */
  useEffect(() => {
    const f = s.doc.importFile; if (!f) return;
    let off = false;
    void (async () => {
      setBusy(BT.importing(f.name));
      try {
        const res = await fetch(s.client.assetUrl(f.id));
        if (!res.ok) throw new Error(BT.downloadFail(res.status));
        const got = convertLark(await readLark(await res.arrayBuffer()));
        if (off) return;
        const next = B.recompute(got.book, usersRef.current), first = next.tables[0];
        ref.current = next; setBook(next); setTid(first.id); setCurId(first.views[0].id); setFilterOn(M.activeFilters(first.views[0]).length > 0);
        if (!s.readonly) {
          s.markDirty(() => ({ content: B.serialize(ref.current), plain: B.plainOfBook(ref.current, usersRef.current) }));
          await s.flush();
          await s.client.imported();
          s.send({ type: 'imported', title: s.doc.title });
        }
        toast(BT.imported(f.name)); setImported(got.notes);
      } catch (e) {
        if (off) return;
        const message = e instanceof LarkError ? (e.code === 'unzip' ? BT.unzipFail : e.code === 'noTables' ? BT.noTables : BT.notLark) : e instanceof Error ? e.message : String(e);
        toast(BT.importFail + message); s.send({ type: 'error', message: BT.importFail + message });
      } finally { if (!off) setBusy(null); }
    })();
    return () => { off = true; };
  }, [s]);

  /* ---------- 数据表 ---------- */
  const switchTable = (id: string) => { const t = B.tableOf(ref.current, id); if (!t) return; setTid(id); setCurId(t.views[0].id); setFilterOn(M.activeFilters(t.views[0]).length > 0); };
  const addTable = (name: string) => { const t = B.newTable(ref.current, name); commitBook((b) => ({ tables: [...b.tables, t] })); switchTable(t.id); };
  const renameTable = (id: string, name: string) => { if (!name) return; commitBook((b) => ({ tables: b.tables.map((t) => (t.id === id ? { ...t, name: B.freshName(b.tables.filter((x) => x.id !== id).map((x) => x.name), name) } : t)) })); };
  const delTable = (id: string) => {
    if (ref.current.tables.length <= 1) { toast(BT.keepOneTable); return; }
    commitBook((b) => B.dropTable(b, id, usersRef.current));
    if (id === tidRef.current) switchTable(ref.current.tables[0].id);
  };

  /* ---------- 记录 ---------- */
  const me = s.doc.user?.id;
  // 改一个格子：顺带记下修改的时间和人（「修改时间」「修改人」字段读它们）。关联要连对方那一侧一起改
  const setVal = useCallback((rid: string, fid: string, v: unknown) => {
    if (roRef.current) return;
    const f = cur().fields.find((x) => x.id === fid), r = cur().records.find((x) => x.id === rid);
    if (M.isLink(f?.type)) { commitBook((b) => B.setLink(b, tidRef.current, rid, fid, M.idsOf(v), me)); return; }
    // 流程：要一步一步走、流转条件没满足的不让改，说清楚还差什么
    if (f?.type === 'stage' && r) { const block = M.stageBlock(cur(), f, r, v, usersRef.current, me ?? ''); if (block) { toast(blockText(block)); return; } }
    commit((c) => ({ ...c, records: c.records.map((r) => (r.id === rid ? { ...r, v: { ...r.v, [fid]: v }, ut: Date.now(), ...(me ? { ub: me } : {}) } : r)) }));
  }, [commit, commitBook, me]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 文本格子里贴的图片（存法见 model.ts 的 imgsOf）：接在后面 / 按文件编号去掉。都按记录现在的样子改，图片传完时格子里的字改过了也不会被盖掉 */
  const patchImgs = useCallback((rid: string, fid: string, fn: (have: M.FileVal[]) => M.FileVal[]) => {
    if (roRef.current) return;
    commit((c) => { const f = M.fld(c, fid); if (f?.type !== 'text') return c; return { ...c, records: c.records.map((r) => (r.id === rid ? { ...M.withImgs(r, fid, fn(M.imgsOf(f, r))), ut: Date.now(), ...(me ? { ub: me } : {}) } : r)) }; });
  }, [commit, me]);
  const addImgs = useCallback((rid: string, fid: string, files: M.FileVal[]) => patchImgs(rid, fid, (have) => [...have, ...files.filter((x) => !have.some((y) => y.id === x.id))]), [patchImgs]);
  const delImg = useCallback((rid: string, fid: string, id: string) => patchImgs(rid, fid, (have) => have.filter((x) => x.id !== id)), [patchImgs]);
  // imgs：表单里文本字段贴的图片，跟着这条新记录
  const addRec = useCallback((preset: Record<string, unknown> = {}, imgs?: Record<string, M.FileVal[]>) => { const id = M.uid('r'); commit((c) => { const { rec, fields } = M.newRecord(c, id, preset, me); const full = Object.entries(imgs ?? {}).reduce((r, [fid, files]) => (M.fld(c, fid)?.type === 'text' ? M.withImgs(r, fid, files) : r), rec); return { ...c, fields, records: [...c.records, full] }; }); return id; }, [commit, me]);
  const delRec = useCallback((rid: string) => commit((c) => ({ ...c, records: c.records.filter((r) => r.id !== rid) })), [commit]);
  /** 打开一条记录；tab 不给就是上次看的那一页 */
  const openRec = useCallback((rid: string, t?: RecTab) => { if (t) setTab(t); setSide(rid); }, []);
  /**
   * 右键菜单「向上 / 向下插入 N 行」：在这条记录的前面 / 后面插进几条空记录（记录在内容里的先后就是没排序时显示的先后）。
   * 视图有排序时新记录排在排序决定的位置、有筛选时可能看不到，这两种情况说一声，免得以为没插进去
   */
  const insertRecs = (rid: string, below: boolean, n: number) => {
    if (roRef.current) return;
    const ids = Array.from({ length: n }, () => M.uid('r'));
    commit((c) => {
      let fields = c.fields; const made: M.Rec[] = [];
      for (const id of ids) { const r = M.newRecord({ ...c, fields }, id, {}, me); fields = r.fields; made.push(r.rec); }
      const at = c.records.findIndex((r) => r.id === rid), records = c.records.slice();
      records.splice(at < 0 ? records.length : at + (below ? 1 : 0), 0, ...made);
      return { ...c, fields, records };
    });
    const c = cur(), v = c.views.find((x) => x.id === view.id) ?? view, sorts = M.sortsOf(v), shown = new Set(M.visibleRecords(c, v, usersRef.current).map((r) => r.id));
    if (ids.some((id) => !shown.has(id))) toast(BT.insHidden(n));
    else if (sorts.length) toast(BT.insSorted(n, sorts.map((x) => M.fld(c, x.fid)?.name ?? '').filter(Boolean).join(listSep)));
  };
  /** 右键菜单「向左 / 向右插入 N 列」：在这个字段旁边插进几个文本字段，名字是没用过的「字段 N」；要改名、改类型点表头 */
  const insertFields = (fid: string, right: boolean, n: number) => {
    if (roRef.current) return;
    commit((c) => {
      const at = c.fields.findIndex((f) => f.id === fid), fields = c.fields.slice(), taken = new Set(fields.map((f) => f.name)), made: M.Field[] = [];
      for (let k = fields.length + 1; made.length < n; k++) { const name = BT.fieldN(k); if (taken.has(name)) continue; taken.add(name); made.push({ id: M.uid('f'), name, type: 'text' }); }
      fields.splice(at < 0 ? fields.length : at + (right ? 1 : 0), 0, ...made);
      return { ...c, fields };
    });
  };
  /** 拖表头的竖线调了列宽：存在视图里，换个视图是各自的宽度；null 是回到默认 */
  const setWidth = (fid: string, w: number | null) => { const widths = { ...(view.widths ?? {}) }; if (w == null) delete widths[fid]; else widths[fid] = M.clampW(w); patchView(view.id, { widths: Object.keys(widths).length ? widths : undefined }); };
  /** 拖出来的行高存进视图；拖到最矮就是「低」那一档（两个都不存）；null 是双击横线，回到菜单里选的那一档 */
  const setRowH = (h: number | null) => patchView(view.id, h == null ? { rowPx: undefined } : M.clampRH(h) <= M.MIN_RH ? { rowPx: undefined, rowH: undefined } : { rowPx: M.clampRH(h) });
  const setStat = (fid: string, k: M.Stat | null) => { const stats = { ...(view.stats ?? {}) }; if (k) stats[fid] = k; else delete stats[fid]; patchView(view.id, { stats: Object.keys(stats).length ? stats : undefined }); };
  const addAndOpen = (preset?: Record<string, unknown>) => { if (ro) return; openRec(addRec(preset), 'info'); };

  /* ---------- 字段 ---------- */
  /** 弹窗里填的变成字段：只留这种类型用得上的设置 */
  const fieldOf = (id: string, spec: FieldSpec): M.Field => ({
    id, name: spec.name, type: spec.type, opts: M.isOptType(spec.type) ? spec.opts : undefined,
    ...(spec.type === 'date' && spec.time ? { time: true } : {}),
    ...((spec.type === 'number' || spec.type === 'currency' || spec.type === 'progress' || spec.type === 'formula') && spec.dec != null ? { dec: spec.dec } : {}),
    ...(spec.type === 'currency' ? { cur: spec.cur || 'CNY' } : {}),
    ...(M.isLink(spec.type) && spec.to ? { to: spec.to } : {}),
    ...(spec.type === 'lookup' ? { pick: spec.pick, ...(spec.from ? { from: spec.from, where: spec.where } : { via: spec.via }), ...(spec.agg && spec.agg !== 'list' ? { agg: spec.agg } : {}) } : {}),
    ...(spec.type === 'formula' ? { expr: spec.expr ?? '' } : {}),
    ...(spec.type === 'button' ? { label: spec.label || undefined, ...(spec.acts?.length ? { acts: spec.acts } : {}) } : {}),
    ...(spec.type === 'stage' && spec.flow && Object.keys(spec.flow).length ? { flow: spec.flow } : {}),
    ...(spec.type === 'barcode' && spec.scan ? { scan: true } : {}),
  });
  const addField = (spec: FieldSpec, at?: number) => {
    const f = fieldOf(M.uid('f'), spec);
    // 双向关联：对方表里同时加上成对的字段
    if (f.type === 'duplex') { commitBook((b) => B.addDuplex(b, tidRef.current, f, at)); return f; }
    commit((c) => {
      const fields = c.fields.slice();
      // 新加的自动编号：已有的记录先编上号
      const num = f.type === 'autonum' ? M.renumber(c.records, f.id) : null;
      fields.splice(at ?? fields.length, 0, num ? { ...f, next: num.next } : f);
      return { ...c, fields, records: num ? num.records : c.records };
    });
    return f;
  };
  const editField = (f: M.Field, spec: FieldSpec) => commitBook((b0) => {
    let b = b0, nf = fieldOf(f.id, spec);
    // 关联的字段不换表；双向的留着成对的字段，不再是双向的就把对方那个改成单向
    if (M.isLink(nf.type) && M.isLink(f.type)) nf = { ...nf, to: f.to, ...(nf.type === 'duplex' && f.type === 'duplex' ? { back: f.back } : {}) };
    if (f.type === 'duplex' && nf.type !== 'duplex') b = B.unpair(b, f);
    b = B.patchTable(b, tidRef.current, (c) => {
      let records = c.records;
      if (nf.type === 'autonum') {
        // 本来就是自动编号的接着原来的号；刚改成自动编号的把已有的记录从 1 编起
        if (f.type === 'autonum') nf = { ...nf, next: f.next };
        else { const num = M.renumber(records, f.id); records = num.records; nf = { ...nf, next: num.next }; }
      } else if (f.type !== nf.type || (nf.type === 'date' && !!f.time !== !!nf.time)) {
        // 文本里贴的图片：换成附件的并进附件，换成别的类型清掉
        records = records.map((r) => M.moveImgs({ ...r, v: { ...r.v, [f.id]: M.coerce(nf, r.v[f.id], usersRef.current, f) } }, f, nf));
      }
      // 改了名：本表的公式里引用它的地方跟着改；它不再是关联了：顺着它的查找引用没东西可查，变成文本留下现在的字
      const fields = B.renameInFormulas(c, f.name, nf.name).map((x) => (x.id === f.id ? nf : M.isLink(f.type) && !M.isLink(nf.type) && x.type === 'lookup' && x.via === f.id ? { id: x.id, name: x.name, type: 'text' as const } : x));
      return { ...c, fields, records };
    });
    // 别的类型改成双向关联：到对方表里补上成对的字段，已有的关联也记到对方那边
    if (nf.type === 'duplex' && f.type !== 'duplex') b = B.pairExisting(b, tidRef.current, f.id);
    return b;
  });
  const delField = (f: M.Field) => {
    if (cur().fields.length <= 1) { toast('至少保留一个字段'); return; }
    commitBook((b) => B.patchTable(B.unpair(b, f), tidRef.current, (c) => ({
      // 顺着这个关联字段的查找引用变成文本，留下现在的字
      fields: c.fields.filter((x) => x.id !== f.id).map((x) => (x.type === 'lookup' && x.via === f.id ? { id: x.id, name: x.name, type: 'text' as const } : x)),
      records: c.records.map((r) => { const v = { ...r.v }; delete v[f.id]; return M.withImgs({ ...r, v }, f.id, []); }),
      views: c.views.map((v) => dropFromView(v, f.id)),
    })));
  };
  const hideField = (fid: string, hidden: boolean) => patchView(view.id, { hidden: hidden ? [...(view.hidden ?? []), fid] : (view.hidden ?? []).filter((x) => x !== fid) });

  /* ---------- 视图 ---------- */
  const addView = (name: string, type: M.ViewType) => {
    const id = M.uid('v'), c = cur();
    const group = type === 'kanban' ? M.firstChoice(c)?.id : type === 'calendar' ? M.firstOf(c, 'date')?.id : undefined;
    commit((x) => ({ ...x, views: [...x.views, { id, name, type, group }] })); setCurId(id);
  };
  const delView = (v: M.View) => { if (cur().views.length <= 1) { toast('至少保留一个视图'); return; } commit((c) => ({ ...c, views: c.views.filter((x) => x.id !== v.id) })); if (v.id === view.id) setCurId(cur().views[0].id); };

  /* ---------- 按钮：依次做设好的几件事（照 Lark 的「点击按钮时」） ---------- */
  const runBtn = useCallback((f: M.Field, rid: string) => {
    if (!f.acts?.length) { toast(BT.btnNone); return; }
    // 只读：改不了记录、发不了消息，只让「打开地址」的按钮用
    if (roRef.current && f.acts.some((a) => a.do !== 'open')) { toast(BT.btnRo); return; }
    const res = B.runButton(ref.current, tidRef.current, rid, f, usersRef.current, me);
    if (res.error) { toast(blockText(res.error)); return; }
    if (res.book !== ref.current) commitBook(() => res.book);
    for (const url of res.open) window.open(url, '_blank', 'noopener');
    // 工作流在宿主的服务器上跑：先把改动存下去，它读到的才是改完的；它改的表会像别人改了一样合并进来
    if (res.flows.length) void s.flush().then(async () => {
      for (const id of res.flows) { const out = await s.client.runFlow(id, { rid, button: true }); toast(out.status === 'fail' ? WT.flowFail + out.error : out.status === 'stop' ? WT.flowStop : WT.flowRan); }
    }).catch((e: unknown) => toast(WT.flowFail + (e instanceof Error ? e.message : String(e))));
    if (!res.msgs.length) { if (res.did && !res.open.length && !res.flows.length) toast(BT.btnDone); return; }
    // 消息交给宿主去发：先把改动存下去，对方点开看到的才是改完的
    void s.flush().then(() => Promise.all(res.msgs.map((m) => s.client.notify(m))))
      .then((list) => toast(BT.btnMsgSent(list.reduce((n, x) => n + x.users + x.groups, 0))))
      .catch((e: unknown) => toast(BT.btnMsgFail + (e instanceof Error ? e.message : String(e))));
  }, [commitBook, me, s]);
  const openChat = useCallback((id: string) => s.send({ type: 'open-chat', convId: id }), [s]);

  /* ---------- 当前视图里的数据 ---------- */
  const recs = useMemo(() => M.visibleRecords(content, view, users), [content, view, users]);
  const fields = useMemo(() => M.visibleFields(content, view), [content, view]);
  /** 右侧面板「上一条 / 下一条」的先后：分了组的照分组以后的来，和眼前看到的一样 */
  const ordered = useMemo(() => (view.type === 'grid' && view.groups?.length ? M.groupRows(content, recs, view.groups, users, new Set()).flatMap((l) => ('r' in l ? [l.r] : [])) : recs), [content, recs, view, users]);
  const sideAt = side ? ordered.findIndex((r) => r.id === side) : -1;

  /* ---------- 宿主消息 ---------- */
  const doExport = async () => {
    try { const blob = await exportXlsx(fields, recs, users, view.name); s.download(blob, `${title || '多维表格'}.xlsx`); toast('已导出 Excel'); }
    catch (e) { toast('导出失败：' + (e instanceof Error ? e.message : String(e))); s.exportFailed(); }
  };
  const applyNlq = (q: string) => {
    const flt = M.nlq(cur(), q, usersRef.current);
    if (!flt) { toast('没看懂这句话。试试「金额大于 30」「负责人是李娜」「已报价的客户」'); return; }
    // 表单视图没有列表，换到第一个能看记录的视图再筛
    let target = view; if (view.type === 'form') { target = cur().views.find((v) => v.type !== 'form') ?? view; setCurId(target.id); }
    patchView(target.id, { filters: [flt] }); setFilterOn(true);
    toast('已筛选：' + M.filterDesc(cur(), flt));
  };
  /** AI 一次加几个字段：只加自己就能用的类型（关联、查找引用、公式要选表、写式子，让人在界面上加） */
  const addFieldsCmd = (args: unknown) => {
    const list = (Array.isArray(args) ? args : [args]).filter((x): x is { name: string; type?: string; opts?: unknown } => !!x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string');
    if (!list.length) { toast('addFields 需要 [{ name, type }] 这样的参数'); return; }
    const simple: M.FieldType[] = (Object.keys(M.FT) as M.FieldType[]).filter((t) => !M.isLink(t) && t !== 'lookup' && t !== 'formula');
    let n = 0;
    for (const it of list) {
      const type = simple.includes(it.type as M.FieldType) ? (it.type as M.FieldType) : 'text';
      const opts = Array.isArray(it.opts) ? it.opts.map((o, i) => (Array.isArray(o) ? [String(o[0]), M.COLORS.includes(String(o[1])) ? String(o[1]) : M.COLORS[i % M.COLORS.length]] : [String(o), M.COLORS[i % M.COLORS.length]]) as M.Opt) : undefined;
      addField({ name: it.name.trim() || '新字段', type, opts: M.isOptType(type) ? (opts?.length ? opts : [['选项 1', 'blue'], ['选项 2', 'green']]) : undefined }); n++;
    }
    toast(`已添加 ${n} 个字段`);
  };
  useHost((m) => {
    if (m.type === 'readonly') setHostRo(m.value);
    else if (m.type === 'title') setTitle(m.title);
    else if (m.type === 'flush') void s.flush();
    else if (m.type === 'export') { if (m.format === 'xlsx') void doExport(); else { toast('多维表格只能导出 Excel'); s.exportFailed(); } }
    else if (m.type === 'insert') {
      if (ro) { toast('只读，不能插入'); return; }
      const text = (m.text ?? (m.html ? stripHtml(m.html) : '')).trim(), t = M.firstOf(cur(), 'text');
      if (!text) return; if (!t) { toast('没有文本字段，插不进去'); return; }
      addRec({ [t.id]: text }); toast('已新增一条记录');
    } else if (m.type === 'command') {
      const a = m.args as { q?: unknown; text?: unknown } | string | undefined;
      if (m.name === 'filter') applyNlq(typeof a === 'string' ? a : String(a?.q ?? a?.text ?? ''));
      else if (m.name === 'summary') s.send({ type: 'selection', text: M.summarize(cur(), recs, usersRef.current, view.name) });
      else if (m.name === 'addFields') { if (ro) toast('只读，不能添加字段'); else addFieldsCmd(typeof a === 'string' ? safeJson(a) : a); }
      else toast('不认识的命令：' + m.name);
    }
  });

  /* ---------- 界面 ---------- */
  const closeSide = useCallback(() => setSide(null), []);
  /** 工作流那一页有没保存的改动时先问一句再走 */
  const flowGuard = useRef<((go: () => void) => void) | null>(null);
  const leaveFlows = (then?: () => void) => { const go = () => { setFlowsOn(false); then?.(); }; if (flowGuard.current) flowGuard.current(go); else go(); };
  const openFieldMenu = useCallback((f: M.Field, at: Pt) => setMenu({ kind: 'field', f, at }), []);
  const openViewMenu = (v: M.View, at: Pt) => { if (!ro) setMenu({ kind: 'view', v, at }); };
  const addFieldBtn = useCallback(() => setModal({ kind: 'field' }), []);
  /** 工具栏的按钮：带图标带字，点了在按钮下面弹出面板 */
  const tool = (kind: 'sort' | 'group' | 'fill' | 'rowh' | 'kgroup', icon: string, label: string, on: boolean, title?: string) => <span className="bs-rowh" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu((m) => (m?.kind === kind ? null : { kind, at: { x: r.left, y: r.bottom + 2 } })); }}><TT icon={icon} label={label} on={on} title={title ?? label} /></span>;
  const sorts = M.sortsOf(view), kgroup = view.type === 'kanban' ? (M.isChoice(M.fld(content, view.group)?.type) ? M.fld(content, view.group) : M.firstChoice(content)) : undefined;
  const selectFields = content.fields.filter((f) => M.isChoice(f.type));

  const body = view.type === 'kanban' ? <KanbanView c={content} view={view} recs={recs} users={users} ro={ro} onOpen={openRec} onAdd={addAndOpen} onSet={setVal} />
    : view.type === 'gallery' ? <GalleryView c={content} view={view} recs={recs} users={users} ro={ro} onOpen={openRec} onAdd={addAndOpen} onSet={setVal} />
    : view.type === 'calendar' ? <CalendarView c={content} view={view} recs={recs} users={users} ro={ro} onOpen={openRec} onAdd={addAndOpen} onSet={setVal} onGroup={(fid) => patchView(view.id, { group: fid })} />
    : view.type === 'form' ? <FormView c={content} view={view} users={users} ro={ro} title={title} onSubmit={(v, imgs) => { addRec(v, imgs); toast('已提交，成为一条新记录'); const g = content.views.find((x) => x.type === 'grid'); if (g) setCurId(g.id); }} />
    : <GridView key={content.id + view.id} c={content} view={view} recs={recs} fields={fields} users={users} ro={ro} onSet={setVal} onAddImgs={addImgs} onDelImg={delImg} onOpen={openRec} onAdd={addRec} onStat={setStat} onFieldMenu={openFieldMenu} onAddField={addFieldBtn} onWidth={setWidth} onRowH={setRowH} onInsertRecs={insertRecs} onInsertFields={insertFields} onDelete={delRec} />;


  const rec = side ? content.records.find((r) => r.id === side) : undefined;
  const ctx = useMemo(() => ({ book, users, groups, me, flows: flows ?? [], run: runBtn, openChat }), [book, users, groups, me, flows, runBtn, openChat]);
  // 记录里填的群变了（别人填了我不在的群）：重新取一次群名单，把名字补上
  useEffect(() => {
    const ids = [...new Set(book.tables.flatMap((t) => t.fields.filter((f) => f.type === 'group').flatMap((f) => t.records.flatMap((r) => M.idsOf(r.v[f.id])))))].sort().join(',');
    if (ids === groupIds.current) return;
    const known = new Set(groups.map((g) => g.id)), first = groupIds.current === '';
    groupIds.current = ids;
    if (!first && ids.split(',').some((id) => id && !known.has(id))) loadGroups();
  }, [book, groups, loadGroups]);
  return <BaseCtx.Provider value={ctx}><div className={cx('ed bs', 'theme-' + theme, ro && 'ro')}>
    {/* 数据表页签：只有一张表又是只读时不占地方 */}
    {book.tables.length > 1 || !ro ? <div className="bs-tbar" role="tablist">
      {book.tables.map((t) => <button type="button" key={t.id} role="tab" aria-selected={t.id === content.id} className={cx('bs-tab', t.id === content.id && !flowsOn && 'on')} onClick={(e) => { if (flowsOn) { leaveFlows(() => { if (t.id !== content.id) switchTable(t.id); }); return; } if (t.id !== content.id) switchTable(t.id); else if (!ro) { const r = e.currentTarget.getBoundingClientRect(); setMenu({ kind: 'table', t, at: { x: r.left, y: r.bottom } }); } }} onContextMenu={(e) => { e.preventDefault(); if (!ro) setMenu({ kind: 'table', t, at: { x: e.clientX, y: e.clientY } }); }}>
        <Icon name="vt-grid" />{t.name}{t.id === content.id && !ro && !flowsOn ? <span className="bs-more" aria-hidden="true"><Icon name="down" /></span> : null}</button>)}
      {ro ? null : <button type="button" className="bs-tab add" onClick={() => setModal({ kind: 'table' })}><Icon name="plus" />{BT.addTable}</button>}
      <span className="spacer" /><button type="button" className={cx('bs-tab wf', flowsOn && 'on')} aria-pressed={flowsOn} onClick={() => (flowsOn ? leaveFlows() : setFlowsOn(true))}><Icon name="wf" />{WT.wf}{flows?.some((w) => w.enabled) ? <i>{flows.filter((w) => w.enabled).length}</i> : null}</button>
    </div> : null}
    {flowsOn ? <FlowsView flows={flows} reload={loadFlows} client={s.client} flush={() => s.flush()} ro={ro} guard={flowGuard} onMakeButton={(flow, name, table) => { const id = B.tableOf(ref.current, table)?.id; if (!id) return; commitBook((b) => B.patchTable(b, id, (c) => ({ ...c, fields: [...c.fields, { id: M.uid('f'), name: B.freshName(c.fields.map((x) => x.name), name), type: 'button', label: name, acts: [{ do: 'flow', flow }] }] }))); toast(WT.wfSaved); }} /> : <>
    <div className="bs-views" role="tablist">
      {content.views.map((v) => <button type="button" key={v.id} role="tab" aria-selected={v.id === view.id} className={cx('bs-view', v.id === view.id && 'on')} onClick={(e) => { if (v.id === view.id) { const r = e.currentTarget.getBoundingClientRect(); openViewMenu(v, { x: r.left, y: r.bottom }); } else { setCurId(v.id); setFilterOn(M.activeFilters(v).length > 0); } }} onContextMenu={(e) => { e.preventDefault(); openViewMenu(v, { x: e.clientX, y: e.clientY }); }}>
        <span className={'bs-vic t-' + M.VT_TINT[v.type]}><Icon name={M.VT[v.type][0]} /></span>{v.name}{v.id === view.id && !ro ? <span className="bs-more" aria-hidden="true"><Icon name="down" /></span> : null}</button>)}
      {ro ? null : <button type="button" className="bs-view add" onClick={() => setModal({ kind: 'view' })}><Icon name="plus" />{WT.view}</button>}
    </div>
    <Toolbar right={view.type !== 'grid' ? <span className="muted bs-count">{WT.recN(recs.length)}</span> : undefined}>
      {!ro && view.type !== 'form' ? <button type="button" className="btn primary sm" onClick={() => addAndOpen()}><Icon name="plus" /><span className="lbl">{WT.addRec}</span></button> : null}
      <TT icon="list" label={WT.fields} on={!!view.hidden?.length} onClick={() => setModal({ kind: 'fields' })} />
      {view.type === 'form' ? null : <>
        <TT icon="filter" label={M.activeFilters(view).length ? `${M.activeFilters(view).length} ${WT.filter}` : WT.filter} on={M.activeFilters(view).length > 0} pressed={filterOn} onClick={() => setFilterOn((x) => !x)} />
        {view.type === 'grid' ? tool('group', 'group', view.groups?.length ? `${view.groups.length} ${WT.group}` : WT.group, !!view.groups?.length) : null}
        {view.type === 'kanban' ? tool('kgroup', 'group', kgroup ? `${WT.group} · ${kgroup.name}` : WT.group, false) : null}
        {tool('sort', 'sort', sorts.length ? `${sorts.length} ${WT.sort}` : WT.sort, sorts.length > 0)}
      </>}
      {/* 行高（照 Lark 的四档）、填色：只有表格视图有；只读的人也能调，只是不保存 */}
      {view.type === 'grid' ? <>{tool('rowh', 'lineheight', BT.rowH, !!view.rowH || !!view.rowPx, `${BT.rowH}：${view.rowPx ? BT.rowHCustom(view.rowPx) : BT.rowHs[view.rowH ?? 's']}`)}{tool('fill', 'fillcolor', WT.fill, !!view.fills?.length)}</> : null}
    </Toolbar>
    {filterOn ? <FilterBar key={content.id + view.id} c={content} users={users} filters={view.filters ?? []} any={!!view.any} onChange={(p) => patchView(view.id, p)} /> : null}
    <div className={cx('ed-body', view.type === 'grid' && 'fill')}>{body}{busy ? <div className="bs-busy"><span className="spin" role="status" /><span>{busy}</span></div> : null}</div></>}

    {menu?.kind === 'field' ? <Popover at={menu.at} onClose={closeMenu}>
      <div className="dmenu-l">{menu.f.name} · {M.FT[menu.f.type][1]}</div>
      {ro ? null : <><MenuItem icon="pen" label="编辑字段（改名 / 改类型）" onClick={() => { setModal({ kind: 'field', field: menu.f }); closeMenu(); }} />
        <MenuItem icon="plus" label="向左插入字段" onClick={() => { setModal({ kind: 'field', at: content.fields.indexOf(menu.f) }); closeMenu(); }} />
        <MenuItem icon="plus" label="向右插入字段" onClick={() => { setModal({ kind: 'field', at: content.fields.indexOf(menu.f) + 1 }); closeMenu(); }} />
        <div className="dmenu-d" /></>}
      {menu.f.type === 'button' ? null : <><MenuItem icon="up" label="升序" on={sorts.some((x) => x.fid === menu.f.id && x.dir === 'asc')} onClick={() => { patchView(view.id, { sort: { fid: menu.f.id, dir: 'asc' }, more: undefined }); closeMenu(); }} />
        <MenuItem icon="down" label="降序" on={sorts.some((x) => x.fid === menu.f.id && x.dir === 'desc')} onClick={() => { patchView(view.id, { sort: { fid: menu.f.id, dir: 'desc' }, more: undefined }); closeMenu(); }} />
        {sorts.some((x) => x.fid === menu.f.id) ? <MenuItem icon="x" label="取消排序" onClick={() => { patchView(view.id, M.sortPatch(sorts.filter((x) => x.fid !== menu.f.id))); closeMenu(); }} /> : null}
        {view.type === 'grid' && M.groupable(menu.f) ? view.groups?.some((x) => x.fid === menu.f.id) ? <MenuItem icon="group" label={WT.ungroup} onClick={() => { const left = view.groups!.filter((x) => x.fid !== menu.f.id); patchView(view.id, { groups: left.length ? left : undefined }); closeMenu(); }} /> : (view.groups?.length ?? 0) < M.MAX_GROUPS ? <MenuItem icon="group" label={WT.groupBy} onClick={() => { patchView(view.id, { groups: [...(view.groups ?? []), { fid: menu.f.id, dir: 'asc' }] }); closeMenu(); }} /> : null : null}
        <MenuItem icon="filter" label="按这个字段筛选" onClick={() => { const cur = (view.filters ?? []).filter((x) => x.fid); if (!cur.some((x) => x.fid === menu.f.id)) patchView(view.id, { filters: [...cur.filter(M.filterActive), { fid: menu.f.id, op: M.hasOpts(menu.f) ? 'eq' : 'has', val: '' }] }); setFilterOn(true); closeMenu(); }} /></>}
      <MenuItem icon="square" label="隐藏字段" onClick={() => { if (fields.length <= 1) toast('至少显示一个字段'); else hideField(menu.f.id, true); closeMenu(); }} />
      {ro ? null : <><div className="dmenu-d" /><MenuItem icon="trash" label="删除字段" crit onClick={() => { setModal({ kind: 'delField', field: menu.f }); closeMenu(); }} /></>}
    </Popover> : null}
    {menu?.kind === 'view' ? <Popover at={menu.at} onClose={closeMenu}>
      <div className="dmenu-l">{menu.v.name} · {M.VT[menu.v.type][1]}</div>
      <MenuItem icon="pen" label="重命名" onClick={() => { setModal({ kind: 'view', view: menu.v }); closeMenu(); }} />
      <MenuItem icon="trash" label="删除视图" crit onClick={() => { if (content.views.length <= 1) toast('至少保留一个视图'); else setModal({ kind: 'delView', view: menu.v }); closeMenu(); }} />
    </Popover> : null}
    {menu?.kind === 'rowh' ? <Popover at={menu.at} onClose={closeMenu}>
      {M.ROW_HS.map((k) => <MenuItem key={k} icon="lineheight" label={BT.rowHs[k]} on={!view.rowPx && (view.rowH ?? 's') === k} onClick={() => { patchView(view.id, { rowH: k === 's' ? undefined : k, rowPx: undefined }); closeMenu(); }} />)}
      {view.rowPx ? <MenuItem icon="lineheight" label={BT.rowHCustom(view.rowPx)} on onClick={closeMenu} /> : null}
      <div className="dmenu-l">{BT.rowDragTip}</div>
    </Popover> : null}
    {menu?.kind === 'sort' ? <LevelsPanel title={WT.sort} hint={WT.sortHint} at={menu.at} max={M.MAX_SORTS} fields={content.fields.filter((f) => f.type !== 'button')} levels={sorts} onChange={(l) => patchView(view.id, M.sortPatch(l))} onClose={closeMenu} /> : null}
    {menu?.kind === 'group' ? <LevelsPanel title={WT.group} hint={WT.groupHint} at={menu.at} max={M.MAX_GROUPS} fields={content.fields.filter(M.groupable)} levels={view.groups ?? []} onChange={(l) => patchView(view.id, { groups: l.length ? l : undefined })} onClose={closeMenu} /> : null}
    {menu?.kind === 'fill' ? <FillPanel c={content} users={users} at={menu.at} fills={view.fills ?? []} onChange={(l) => patchView(view.id, { fills: l.length ? l : undefined })} onClose={closeMenu} /> : null}
    {menu?.kind === 'kgroup' ? <PickList at={menu.at} items={selectFields.length ? selectFields.map(fieldItem) : [{ id: '', label: WT.noChoice }]} value={kgroup?.id} onPick={(id) => { if (id) patchView(view.id, { group: id }); closeMenu(); }} onClose={closeMenu} /> : null}
    {menu?.kind === 'table' ? <Popover at={menu.at} onClose={closeMenu}>
      <div className="dmenu-l">{menu.t.name}</div>
      <MenuItem icon="pen" label={BT.rename} onClick={() => { setModal({ kind: 'table', table: menu.t }); closeMenu(); }} />
      <MenuItem icon="trash" label={BT.delTable} crit onClick={() => { if (book.tables.length <= 1) toast(BT.keepOneTable); else setModal({ kind: 'delTable', table: menu.t }); closeMenu(); }} />
    </Popover> : null}

    {rec && !flowsOn ? <RecordPanel c={content} rec={rec} users={users} ro={ro} tab={tab} onTab={setTab} pos={{ i: sideAt, n: ordered.length }} onStep={(d) => { const r = ordered[sideAt + d]; if (r) setSide(r.id); }} onSet={setVal} onAddImgs={addImgs} onDelImg={delImg} onDelete={delRec} onClose={closeSide} /> : null}
    {modal?.kind === 'field' ? <FieldModal field={modal.field} records={content.records} book={book} tid={content.id} onOk={(spec) => { if (modal.field) editField(modal.field, spec); else addField(spec, modal.at); setModal(null); }} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'fields' ? <FieldsModal c={content} view={view} ro={ro} onHide={hideField} onEdit={(f) => setModal({ kind: 'field', field: f })} onDelete={(f) => { delField(f); }} onAdd={() => setModal({ kind: 'field' })} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'view' ? <ViewModal view={modal.view} onOk={(name, type) => { if (modal.view) patchView(modal.view.id, { name }); else addView(name, type); setModal(null); }} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'delView' ? <Confirm title="删除视图" text={`删除视图「${modal.view.name}」？记录不会受影响。`} ok="删除" danger onOk={() => delView(modal.view)} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'delField' ? <Confirm title="删除字段" text={`删除「${modal.field.name}」会连同所有记录里这一列的值一起删掉，确定？`} ok="删除" danger onOk={() => delField(modal.field)} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'table' ? <TableModal name={modal.table?.name} onOk={(name) => { if (modal.table) renameTable(modal.table.id, name); else addTable(name); setModal(null); }} onClose={() => setModal(null)} /> : null}
    {modal?.kind === 'delTable' ? <Confirm title={BT.delTable} text={BT.delTableAsk(modal.table.name)} ok="删除" danger onOk={() => delTable(modal.table.id)} onClose={() => setModal(null)} /> : null}
    {imported ? <ImportResultModal notes={imported} onClose={() => setImported(null)} /> : null}
    <Toaster />
  </div></BaseCtx.Provider>;
}

/** 删掉一个字段：视图里用到它的地方都去掉 */
function dropFromView(v: M.View, fid: string): M.View {
  const without = <T extends { fid: string }>(l: T[] | undefined) => { const n = l?.filter((x) => x.fid !== fid); return n?.length ? n : undefined; }, key = <T,>(o: Record<string, T> | undefined) => { if (!o || !(fid in o)) return o; const n = { ...o }; delete n[fid]; return Object.keys(n).length ? n : undefined; };
  const fills = v.fills?.filter((x) => x.when.fid !== fid);
  return { ...v, hidden: v.hidden?.filter((x) => x !== fid), filters: v.filters?.filter((x) => x.fid !== fid), ...M.sortPatch(M.sortsOf(v).filter((x) => x.fid !== fid)), group: v.group === fid ? undefined : v.group, groups: without(v.groups), fills: fills?.length ? fills : undefined, widths: key(v.widths), stats: key(v.stats) };
}
const safeJson = (s: string): unknown => { try { return JSON.parse(s); } catch { return s; } };
/** 流程被挡住时的说明 */
const blockText = (b: NonNullable<ReturnType<typeof M.stageBlock>>) => (b.why === 'order' ? BT.blockOrder(b.next) : b.why === 'who' ? WT.blockWho(b.stage, b.fields.join(listSep)) : BT.blockNeed(b.stage, b.missing.join(listSep)));
