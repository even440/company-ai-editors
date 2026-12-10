/**
 * 页面缩放（用户 2026-12-10：「文档不支持滑动鼠标滚轮放大页面，在投屏时影响参会人观看体验」）。
 * 按住 Ctrl（Mac 上 ⌘ 也行）滚滚轮、或者在触控板上两指捏合，正文那一页放大 / 缩小；右下角的「− 100% +」也能调，点中间的百分比回到 100%。
 * 只是自己这边怎么看，不改文档、别人不受影响，只读的人也能用；同一个窗口里换一篇文档还是这个比例（投屏时不用每篇再调），关掉窗口就回到 100%。
 * 做法是给正文那一页设 CSS 的 zoom：字和图一起变大，页宽跟着变宽、到窗口那么宽就不再变宽而是重新排版，所以放大以后不用左右拖着看。
 * 浏览器自己的 Ctrl+滚轮（整个网页一起放大）在正文上被这个替掉了；桌面版本来就没有。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from '../shell/ui';
import { T } from './i18n';

export const ZOOM_MIN = 0.5, ZOOM_MAX = 3;
const KEY = 'cai.doc.zoom';
const clamp = (z: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(z * 100) / 100));
const saved = (): number => { try { const z = Number(sessionStorage.getItem(KEY)); return z >= ZOOM_MIN && z <= ZOOM_MAX ? z : 1; } catch { return 1; } };

/** box 是正文的滚动容器。返回现在的比例和调比例的函数（by 是加减多少，比如 0.1） */
export function useZoom(box: RefObject<HTMLDivElement | null>): { zoom: number; setZoom: (z: number) => void; zoomBy: (d: number) => void } {
  const [zoom, set] = useState(saved);
  const cur = useRef(zoom);
  /** 缩放前鼠标（或窗口中间）指着的内容，换了比例以后还让它待在那儿 */
  const anchor = useRef<{ y: number; top: number; from: number } | null>(null);
  const apply = useCallback((next: number, y?: number) => {
    const z = clamp(next), el = box.current;
    if (z === cur.current) return;
    if (el) anchor.current = { y: y ?? el.clientHeight / 2, top: el.scrollTop, from: cur.current };
    cur.current = z; set(z);
    try { if (z === 1) sessionStorage.removeItem(KEY); else sessionStorage.setItem(KEY, String(z)); } catch { /* 存不了就只管这一次 */ }
  }, [box]);
  useLayoutEffect(() => {
    const a = anchor.current, el = box.current;
    anchor.current = null;
    if (a && el) el.scrollTop = (a.top + a.y) * (zoom / a.from) - a.y;
  }, [zoom, box]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const y = e.clientY - el.getBoundingClientRect().top;
      // 鼠标滚轮一格一格的：一格 10%，落在整十上；触控板捏合是连续的小数，跟着手走
      if (Math.abs(e.deltaY) >= 40 && e.deltaMode === 0 || e.deltaMode !== 0) apply(Math.round(cur.current * 10 + (e.deltaY < 0 ? 1 : -1)) / 10, y);
      else if (e.deltaY) apply(cur.current * Math.exp(-e.deltaY * 0.01), y);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [box, apply]);
  const setZoom = useCallback((z: number) => apply(z), [apply]);
  const zoomBy = useCallback((d: number) => apply(Math.round((cur.current + d) * 10) / 10), [apply]);
  return { zoom, setZoom, zoomBy };
}

/** 右下角的一小条：查找、缩小、百分比（点了回到 100%）、放大 */
export function ViewTools({ zoom, onZoom, onZoomBy, onFind }: { zoom: number; onZoom: (z: number) => void; onZoomBy: (d: number) => void; onFind?: () => void }) {
  return (
    <div className="doc-view" role="group" aria-label={T.zoom}>
      {onFind ? <><button type="button" className="doc-view-b" title={T.findTip} aria-label={T.findTip} onClick={onFind}><Icon name="search" /></button><span className="doc-view-sep" /></> : null}
      <button type="button" className="doc-view-b" disabled={zoom <= ZOOM_MIN} title={T.zoomOut} aria-label={T.zoomOut} onClick={() => onZoomBy(-0.1)}><Icon name="zoomout" /></button>
      <button type="button" className="doc-view-b pct" title={T.zoomReset} aria-label={T.zoomReset} onClick={() => onZoom(1)}>{Math.round(zoom * 100)}%</button>
      <button type="button" className="doc-view-b" disabled={zoom >= ZOOM_MAX} title={T.zoomIn} aria-label={T.zoomIn} onClick={() => onZoomBy(0.1)}><Icon name="zoomin" /></button>
    </div>
  );
}
