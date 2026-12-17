/** 填写表单：预览填写页签和 mode=fill 的填写页都用它。blocked 有值时不能提交（已填过、已截止、没发布） */
import { useState } from 'react';
import { Icon, Select, toast } from '../shell/ui';
import { AttList } from './att';
import { T } from './i18n';
import type { Answers, SurveyContent } from './model';

interface Props { title: string; c: SurveyContent; collecting: boolean; blocked: string | null; fillMode: boolean; onSubmit: (a: Answers) => Promise<boolean> }

export function FillTab({ title, c, collecting, blocked, fillMode, onSubmit }: Props) {
  const [answers, setAnswers] = useState<Answers>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const set = (id: string, v: string | string[]) => setAnswers((a) => ({ ...a, [id]: v }));
  const toggle = (id: string, o: string) => setAnswers((a) => { const cur = Array.isArray(a[id]) ? (a[id] as string[]) : []; return { ...a, [id]: cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o] }; });

  const submit = async () => {
    if (blocked) { toast(blocked); return; }
    for (let i = 0; i < c.qs.length; i++) {
      const q = c.qs[i], v = answers[q.id];
      if (q.req && (v == null || v === '' || (Array.isArray(v) && !v.length))) { toast(T.reqMissing(i + 1)); document.getElementById('fq-' + q.id)?.scrollIntoView({ block: 'center' }); return; }
    }
    const out: Answers = {};
    for (const q of c.qs) { const v = answers[q.id]; if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) out[q.id] = v; }
    setBusy(true);
    try { if (await onSubmit(out)) { setDone(true); setAnswers({}); } } finally { setBusy(false); }
  };

  if (done) return <div className="sv-fill sv-done" role="status"><Icon name="check" /><h2>{T.submitted}</h2><p className="muted">{T.thanks}</p>{fillMode ? null : <button type="button" className="btn" onClick={() => setDone(false)}>{T.again}</button>}</div>;
  const dis = !!blocked;
  return <form className="sv-fill" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
    <h2>{title}</h2>
    {c.desc ? <p className="muted sv-desc-p">{c.desc}</p> : null}
    <AttList list={c.att} />
    {blocked ? <div className="note warn">{blocked}</div> : !collecting ? <div className="note warn">{T.previewNote}</div> : null}
    {c.qs.map((q, i) => <div className="sv-fq" key={q.id} id={'fq-' + q.id}>
      <b>{i + 1}. {q.t}{q.req ? <i className="sv-req" title={T.req}>*</i> : null}</b>
      <AttList list={q.att} />
      {q.type === 'single' ? (q.opts ?? []).map((o) => <label className="sv-choice" key={o}><input type="radio" className="check" name={q.id} value={o} checked={answers[q.id] === o} disabled={dis} onChange={() => set(q.id, o)} />{o}</label>)
        : q.type === 'multi' ? (q.opts ?? []).map((o) => <label className="sv-choice" key={o}><input type="checkbox" className="check" name={q.id} value={o} checked={Array.isArray(answers[q.id]) && (answers[q.id] as string[]).includes(o)} disabled={dis} onChange={() => toggle(q.id, o)} />{o}</label>)
        : q.type === 'select' ? <Select aria-label={q.t} value={(answers[q.id] as string) ?? ''} disabled={dis} onChange={(v) => set(q.id, v)} options={[['', T.choose], ...(q.opts ?? [])]} />
        : q.type === 'rate'
          // DOM 里 5 在前、1 在后，配合 .sv-rate 的 row-reverse 显示成 1…5，选中的星星和它左边的一起点亮
          ? <div className="sv-rate" role="radiogroup" aria-label={q.t}>{[5, 4, 3, 2, 1].map((n) => <label key={n} title={T.points(n)}><input type="radio" name={q.id} value={n} checked={answers[q.id] === String(n)} disabled={dis} onChange={() => set(q.id, String(n))} /><span>★</span></label>)}</div>
        : q.type === 'date' ? <input className="input" type="date" aria-label={q.t} value={(answers[q.id] as string) ?? ''} disabled={dis} onChange={(e) => set(q.id, e.target.value)} />
        : <textarea className="input" rows={2} placeholder={T.input} aria-label={q.t} value={(answers[q.id] as string) ?? ''} disabled={dis} onChange={(e) => set(q.id, e.target.value)} />}
    </div>)}
    <div><button type="submit" className="btn primary" disabled={dis || busy}>{busy ? T.submitting : T.submit}</button></div>
  </form>;
}
