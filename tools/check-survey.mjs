/**
 * 问卷不碰界面的那部分（survey/model.ts、survey/ai.ts）的自测：附加的文档怎么存、怎么规范化、几个人同时改怎么合并。
 *   node --experimental-strip-types tools/check-survey.mjs
 * 全部通过时最后一行是「全部通过（N 组）」，有不过的会列出来、退出码是 1。写法和 check-base.mjs 一样
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(spec, ctx, next) { try { return next(spec, ctx); } catch (e) { if (spec.startsWith('.')) return next(spec + '.ts', ctx); throw e; } } });
globalThis.location = { search: '?ui=zh-CN' };
globalThis.document = { documentElement: {} };

const ED = new URL('../apps/editors/src/survey/', import.meta.url).href;
const M = await import(ED + 'model.ts'), A = await import(ED + 'ai.ts');
const { merge3 } = await import(new URL('../packages/bridge/src/merge.ts', import.meta.url).href);
let n = 0; const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('✗', name, '\n ', e.message); process.exitCode = 1; } };

const file = (id, name = id + '.pdf') => ({ id, src: 'file', name, size: 10, mime: 'application/pdf' });
const doc = (id, name = id) => ({ id, src: 'doc', name, kind: 'sheet' });
const survey = (more = {}) => ({ desc: '', qs: [{ id: 'q1', type: 'text', t: '看完有什么意见', req: false }], set: { anon: false, once: true, due: '' }, ...more });

t('没附加过的问卷不多出 att', () => { const c = M.normalize(survey()); assert.equal('att' in c, false); assert.equal('att' in c.qs[0], false); assert.equal('att' in M.normalize({}), false); });
t('说明和题目的附件都留着，认不得的去掉', () => {
  const c = M.normalize(survey({ att: [file('f1'), { id: 'x' }, null, { id: 'f1', src: 'file', name: '重复' }, { id: 'd1', src: 'doc', name: '制度', kind: '没有的格式' }], qs: [{ id: 'q1', type: 'text', t: 'a', att: [doc('d2')] }] }));
  assert.deepEqual(c.att, [file('f1'), { id: 'd1', src: 'doc', name: '制度', kind: 'doc' }]);
  assert.deepEqual(c.qs[0].att, [doc('d2')]);
  assert.deepEqual(M.linkedIds(c), ['d1', 'd2']);
});
t('附加：不重复、到上限为止；移除最后一份后不留空数组', () => {
  const c = M.normalize(survey());
  assert.equal(M.addAtts(c, [file('f1'), file('f1'), doc('d1')]), 0); assert.equal(c.att.length, 2);
  assert.equal(M.addAtts(c, Array.from({ length: M.ATT_MAX }, (_, i) => file('n' + i))), 2); assert.equal(c.att.length, M.ATT_MAX);
  for (const a of [...c.att]) M.delAtt(c, a.id);
  assert.equal('att' in c, false);
});
t('纯文本带上附件的名字', () => { const s = M.plainOf(M.normalize(survey({ att: [file('f1', '报销制度.pdf')], qs: [{ id: 'q1', type: 'text', t: 'a', att: [doc('d1', '预算表')] }] }))); assert.match(s, /附加文档: 报销制度\.pdf/); assert.match(s, /附加文档: 预算表/); });
t('两个人各附加一份，都在', () => {
  const base = M.normalize(survey()), mine = structuredClone(base), theirs = structuredClone(base);
  M.addAtts(mine, [file('f1')]); M.addAtts(theirs, [file('f2')]); M.addAtts(theirs.qs[0], [doc('d1')]);
  const c = M.normalize(merge3(base, mine, theirs));
  assert.deepEqual(c.att.map((a) => a.id).sort(), ['f1', 'f2']); assert.deepEqual(c.qs[0].att, [doc('d1')]);
});
t('AI 出的题替换默认题，但不冲掉附加过文档的题', () => {
  const c = M.emptyContent(); assert.equal(A.isBlank(c), true);
  M.addAtts(c, [file('f1')]); assert.equal(A.isBlank(c), true);
  A.applyAi(c, A.parseQuestions('1. [text] 新题')); assert.equal(c.qs.length, 1); assert.equal(c.att.length, 1);
  const d = M.emptyContent(); M.addAtts(d.qs[0], [file('f1')]); assert.equal(A.isBlank(d), false);
});

if (!process.exitCode) console.log(`全部通过（${n} 组）`);
