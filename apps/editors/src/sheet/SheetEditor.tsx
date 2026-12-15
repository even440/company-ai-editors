/**
 * 表格编辑器：Univer 开源核心接到编辑会话上。
 * 内容是 Univer 的 IWorkbookData；格子、行列、合并、样式等任何修改模型的 mutation 都算改动，停下来后由会话自动保存。
 * 宿主消息：export（xlsx / csv）、insert（末尾追加一行文字）、readonly、title；theme 和 flush 由会话处理。
 * 评论（comments.tsx）：comments / comment-focus / comment-pending 交给 SheetComments，评论不改格子、不保存，只读也能评论。
 */
import { useEffect, useRef, useState } from 'react';
import { CommandType, createUniver, defaultTheme, type FUniver, type IWorkbookData } from '@univerjs/presets';
import { WorkbookPermissionService, type FWorkbook } from '@univerjs/preset-sheets-core';
import { safeName, type Live, type Session } from '@cai/bridge';
import { useHost, useTheme } from '../shell/session';
import { Icon, Toaster, toast } from '../shell/ui';
import { SheetComments } from './comments';
import { centerMerged, csvBlob, emptyWorkbook, fromSheetJS, isWorkbookData, lastRowOf, plainOf, readSpreadsheet, withRoom, xlsxBlob } from './convert';
import { applyCells, cellChanges } from './live';
import { T } from './i18n';
import { ImageStore } from './images';
import type { SheetLocale } from './locales';
import { centerOnMerge, mergeInContextMenu } from './merge';
import { sheetPresets } from './plugins';
import { readExtras } from './xlsx';
import { packResources, unpackResources } from './resources';
import { SheetTools, ToolDialogs, type ToolDialog } from './tools';

/** 改内容的 mutation 编号的前缀：格子、行列、筛选、条件格式、备注、图片是 sheet.mutation.，链接是 sheets.mutation.，下拉列表 / 数据验证是 data-validation.mutation. */
const CHANGE = /^(sheets?|data-validation)\.mutation\./;
/** 这些 mutation 不改内容（渲染时算行高、过滤器脏标记、权限点、展开收起备注、空操作），不算改动 */
const NOT_A_CHANGE = new Set([
  'sheet.mutation.empty',
  'sheet.mutation.set-worksheet-row-auto-height',
  'sheet.mutation.mark-dirty-filter-change',
  'sheet.mutation.set-worksheet-permission-points',
  'sheet.mutation.data-validation-formula-mark-dirty',
  'sheet.mutation.toggle-note-popup',
]);

/** 宿主插入的 HTML 变成多行文字：段落、换行当行，单元格当制表符 */
function htmlToText(html: string): string {
  const marked = html.replace(/<\/(p|div|tr|li|h[1-6])>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, '\t');
  return new DOMParser().parseFromString(marked, 'text/html').body.textContent ?? '';
}

/** 在当前工作表末尾的空行追加文字：每行一行，制表符分列，数字串存成数字 */
function appendText(wb: FWorkbook, text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).map((l) => l.split('\t'));
  if (!lines.length) return;
  const sh = wb.getActiveSheet();
  const start = lastRowOf(wb.save().sheets[sh.getSheetId()]) + 1;
  const cols = Math.max(...lines.map((l) => l.length));
  const moreRows = start + lines.length - sh.getMaxRows();
  if (moreRows > 0) sh.insertRowsAfter(sh.getMaxRows() - 1, moreRows + 10);
  const moreCols = cols - sh.getMaxColumns();
  if (moreCols > 0) sh.insertColumns(sh.getMaxColumns(), moreCols);
  const cell = (x: string | undefined) => {
    if (x === undefined || x === '') return {};
    const n = Number(x);
    return { v: x.trim() !== '' && Number.isFinite(n) && !/^0\d/.test(x.trim()) ? n : x };
  };
  sh.getRange(start, 0, lines.length, cols).setValues(lines.map((l) => Array.from({ length: cols }, (_, i) => cell(l[i]))));
  sh.getRange(start, 0).activate();
}

export function SheetEditor({ session: s, locale }: { session: Session; locale: SheetLocale }) {
  const box = useRef<HTMLDivElement>(null);
  const inst = useRef<FUniver | null>(null), cmtRef = useRef<SheetComments | null>(null), toolsRef = useRef<SheetTools | null>(null);
  const [dialog, setDialog] = useState<ToolDialog | null>(null);
  const [ro, setRo] = useState(s.readonly);
  const [busy, setBusy] = useState<string | null>(null);
  /** 宿主发过 comments（支持评论）以后，只读提示条上出「评论」按钮：只读时 Univer 的右键菜单不出来 */
  const [cmtOn, setCmtOn] = useState(false);
  const theme = useTheme();

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const images = new ImageStore(s.client, () => toast(T.imageFailed));
    const { univer, univerAPI: api } = createUniver({
      locale: locale.type,
      locales: { [locale.type]: locale.dict },
      theme: defaultTheme,
      darkMode: s.theme === 'dark',
      presets: sheetPresets(el, images),
    });
    inst.current = api;
    // 开发时把 API 挂到 window 上，截图脚本和控制台调试用；正式构建里没有
    if (import.meta.env.DEV) (window as unknown as { univerAPI?: FUniver }).univerAPI = api;
    // 评论：宿主可能在这之前就发来了列表（会话替我们记着）
    const cmt = new SheetComments(univer, api, (m) => s.send(m), toast);
    cmtRef.current = cmt;
    const c0 = s.lastHost('comments'), p0 = s.lastHost('comment-pending'), f0 = s.lastHost('comment-focus');
    if (c0) { cmt.setItems(c0.items); setCmtOn(true); }
    if (p0) cmt.setPending(p0.anchor);
    if (f0) cmt.focus(f0.cid);
    const tools = new SheetTools(univer, api, () => s.readonly, setDialog);
    toolsRef.current = tools;
    let disposed = false;
    // 工作簿刚建好的一小段时间里，Univer 自己会跑一些 mutation（算公式、量行高），不算改动
    let settling = true;
    const snapshot = () => {
      const data: IWorkbookData = { ...unpackResources(api.getActiveWorkbook()!.save()), name: s.doc.title };
      return { content: data, plain: plainOf(data) };
    };
    api.addEvent(api.Event.CommandExecuted, (e) => {
      if (settling || e.type !== CommandType.MUTATION || !CHANGE.test(e.id) || NOT_A_CHANGE.has(e.id)) return;
      if (e.options?.fromCollab || e.options?.fromChangeset) return;
      s.markDirty(snapshot);
    });
    // 只读靠 Univer 的工作簿权限：Edit 等权限点关掉后，单元格编辑、粘贴、工具栏、右键菜单都会禁用。
    // 工作簿加进来后 Univer 会异步把权限点初始化成「允许」，所以要等它初始化完（unitPermissionInitStateChange$ 发 true）再设，早了会被冲掉。
    const applyPermission = () => {
      const wb = api.getActiveWorkbook();
      if (!wb) return;
      const perm = wb.getWorkbookPermission();
      void (s.readonly ? perm.setReadOnly() : perm.setEditable()).catch(() => { /* 本地权限服务不会失败 */ });
    };
    // 权限服务要等插件启动（第一次建工作簿时）才注册进来，所以在建完工作簿后再去拿
    const watchPermissionInit = (): { unsubscribe(): void } => {
      try {
        return univer.__getInjector().get(WorkbookPermissionService).unitPermissionInitStateChange$.subscribe((ready) => { if (ready && s.readonly) applyPermission(); });
      } catch {
        const t = setTimeout(() => { if (s.readonly) applyPermission(); }, 500); // 拿不到服务（不该发生）就稍后直接设
        return { unsubscribe: () => clearTimeout(t) };
      }
    };
    let permissionInit: { unsubscribe(): void } | null = null;
    let mergeCenter: { dispose(): void } | null = null;
    let liveOn = false;
    const load = (data: IWorkbookData) => {
      settling = true;
      // 行列补到铺满屏幕（按屏幕宽度算，窗口以后拉大也够）；合并的格子没设过对齐的居中
      const wb = api.createWorkbook(packResources(centerMerged(withRoom(data, Math.max(el.clientWidth, window.screen?.width ?? 0)))));
      permissionInit ??= watchPermissionInit();
      if (!mergeCenter) { mergeInContextMenu(api); tools.install(); }
      mergeCenter ??= centerOnMerge(univer);
      cmt.attach(wb);
      // 第一次装好、Univer 自己的改动跑完以后接上「别人的改动合并进来」：这时的样子算和服务器一致
      setTimeout(() => { settling = false; if (!liveOn && !disposed) { liveOn = true; s.live(live); } }, 800);
      return wb;
    };
    const fallback = () => emptyWorkbook(s.docId, s.doc.title);
    /** 结构变了（行列、合并、工作表……）：整个工作簿重建，恢复当前工作表、选中区域、滚动位置 */
    const recreate = (data: IWorkbookData) => {
      const old = api.getActiveWorkbook(), sh0 = old?.getActiveSheet(), sheetId = sh0?.getSheetId();
      const r0 = sh0?.getSelection()?.getActiveRange();
      const sel = r0 ? [r0.getRow(), r0.getColumn(), r0.getHeight(), r0.getWidth()] as const : null;
      const scroll = sheetId ? old?.getScrollStateBySheetId(sheetId) : null;
      const backup = old ? old.save() : null;
      if (old) api.disposeUnit(old.getId());
      let wb: FWorkbook;
      // 新内容建不起来：把原来的装回去再报错（不然界面空着，取内容、保存都会出错；会话连续几次换不上会提示刷新）
      try { wb = load(data); }
      catch (e) { if (backup && !api.getActiveWorkbook()) load(backup); throw e; }
      const target = sheetId ? wb.getSheetBySheetId(sheetId) : null;
      if (target) wb.setActiveSheet(target);
      const sh = wb.getActiveSheet();
      try {
        if (sel) sh.getRange(sel[0], sel[1], sel[2], sel[3]).activate();
        if (scroll) sh.scrollToCell(scroll.sheetViewStartRow, scroll.sheetViewStartColumn);
      } catch { /* 原来的位置在新内容里没有了：停在开头 */ }
      // 新建的工作簿权限点默认都是「允许」（只读的人重建后能打字了：发布窗口 company-ai-96 审查时提的，本机复现过）。
      // 只读时马上设回去，Univer 自己的初始化跑完（和 settling 一样 0.8 秒）再设一次
      if (s.readonly) { applyPermission(); setTimeout(() => { if (!disposed && s.readonly) applyPermission(); }, 800); }
    };
    /** 别人保存了：合并好的内容换进来（bridge 会话的 live；只改格子还是整个重建见 live.ts）。格子里正在打字时先等一等 */
    const live: Live = {
      snapshot,
      apply: (content) => {
        const next = isWorkbookData(content) ? content : fallback();
        const wb = api.getActiveWorkbook();
        if (!wb) { load(next); return; }
        const changes = cellChanges(unpackResources(wb.save()), unpackResources(next));
        if (changes) applyCells(univer, wb.getId(), changes); else recreate(next);
      },
      busy: () => !!api.getActiveWorkbook()?.isCellEditing(),
    };

    void (async () => {
      const f = s.doc.importFile;
      if (!f) { load(isWorkbookData(s.doc.content) ? s.doc.content : fallback()); return; }
      setBusy(T.importing(f.name));
      let loaded = false; // 保存那一步失败时不要再建一次工作簿
      try {
        const res = await fetch(s.client.assetUrl(f.id));
        if (!res.ok) throw new Error(T.downloadFailed(res.status));
        const buf = await res.arrayBuffer();
        // 样式读坏了不耽误内容进来
        const extras = await readExtras(buf).catch((e: unknown) => { console.error(e); return null; });
        const data = fromSheetJS(readSpreadsheet(buf), s.docId, s.doc.title, extras);
        if (disposed) return;
        load(data);
        loaded = true;
        if (!s.readonly) {
          s.markDirty(snapshot);
          await s.flush();
          await s.client.imported();
          s.send({ type: 'imported', title: s.doc.title });
        }
        toast(T.imported(f.name));
      } catch (e) {
        if (disposed) return;
        const message = e instanceof Error ? e.message : '';
        if (!loaded) load(isWorkbookData(s.doc.content) ? s.doc.content : fallback());
        toast(T.importFailed(message));
        s.send({ type: 'error', message: T.importFailed(message) });
      } finally { if (!disposed) setBusy(null); }
    })();

    return () => { disposed = true; inst.current = null; cmtRef.current = null; tools.dispose(); toolsRef.current = null; cmt.dispose(); permissionInit?.unsubscribe(); mergeCenter?.dispose(); univer.dispose(); };
  }, [s]);

  // 主题跟着宿主：Univer 自带深色模式；评论标记的颜色也重新取
  useEffect(() => { inst.current?.toggleDarkMode(theme === 'dark'); cmtRef.current?.themeChanged(); }, [theme]);

  useHost((m) => {
    // 评论的消息工作簿建好之前也收：先记在 SheetComments 里
    const cmt = cmtRef.current;
    if (m.type === 'comments') { cmt?.setItems(m.items); setCmtOn(true); return; }
    if (m.type === 'comment-focus') { cmt?.focus(m.cid); return; }
    if (m.type === 'comment-pending') { cmt?.setPending(m.anchor); return; }
    const api = inst.current, wb = api?.getActiveWorkbook();
    if (!api || !wb) return;
    if (m.type === 'export') {
      const data = wb.save(), name = safeName(s.doc.title);
      if (m.format === 'xlsx') xlsxBlob(data).then((b) => s.download(b, `${name}.xlsx`)).catch((e: unknown) => { console.error(e); toast(T.exportFailed); s.exportFailed(); });
      else if (m.format === 'csv') s.download(csvBlob(data, wb.getActiveSheet().getSheetId()), `${name}.csv`);
      else { toast(T.exportUnsupported(m.format)); s.exportFailed(); }
    } else if (m.type === 'insert') {
      if (s.readonly) { toast(T.readonlyInsert); return; }
      appendText(wb, m.text ?? (m.html ? htmlToText(m.html) : ''));
    } else if (m.type === 'readonly') {
      s.doc.readonly = m.value;
      const perm = wb.getWorkbookPermission();
      void (s.readonly ? perm.setReadOnly() : perm.setEditable());
      setRo(s.readonly);
    } else if (m.type === 'title') {
      // 标题由宿主改；记下来，下次保存时写进工作簿的名字
      s.doc.title = m.title;
      document.title = m.title;
    }
  });

  return (
    <div className="ed sh-ed">
      {ro ? (
        <div className="sh-ro" role="status">
          <Icon name="lock" /><b>{T.readonly}</b><span>{T.readonlyText}{cmtOn ? T.readonlyComment : ''}</span>
          {cmtOn ? <button type="button" className="btn sm" title={T.commentTip} onClick={() => cmtRef.current?.create()}><Icon name="chat" />{T.comment}</button> : null}
        </div>
      ) : null}
      <div className="sh-wrap">
        <div className="sh-univer" ref={box} />
        {busy ? <div className="sh-busy"><span className="spin" role="status" aria-label={T.loading} /><span>{busy}</span></div> : null}
      </div>
      {toolsRef.current ? <ToolDialogs dialog={dialog} tools={toolsRef.current} onClose={() => setDialog(null)} /> : null}
      <Toaster />
    </div>
  );
}
