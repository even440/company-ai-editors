# Company AI 编辑器：项目约定

这是 Company AI 协作平台的在线编辑器仓库（AGPL-3.0，独立于平台本体）。每种格式一个页面，宿主用 iframe 打开，内容读写走宿主接口。先读 `packages/bridge/src/protocol.ts`、`packages/bridge/src/session.ts` 和 `apps/editors/src/shell/`。

## 结构

- `packages/bridge`：地址参数、接口客户端、自动保存会话、postMessage 消息类型。不要在这里放某一种格式的逻辑。
- `apps/editors/<格式>/index.html` + `main.tsx`：入口（React 19 + Vite）。`main.tsx` 只做 `mount((s) => <XxxEditor session={s} />)`。
- `apps/editors/src/<格式>/`：这种格式的组件、内容格式说明 `README.md`、导入导出。
- `apps/editors/src/shell/`：会话（`session.tsx`：`mount`、`useSession`、`useHost`、`useTheme`）、组件（`ui.tsx`：`Icon`、`TT`、`Toolbar`、`Select`、`Toggle`、`Field`、`Modal`、`Confirm`、`toast`、`Toaster`）、图标（`icons.ts`，和平台共用的 16×16 描边图标）、样式（`base.css` 是平台的全套样式，`shell.css` 是编辑器外壳）。
- `apps/slides`：PPTist 的 fork（Vue 3）。改动尽量集中在 `src/cai/` 和少数几个接入点，每处改动在 `apps/slides/CHANGES.md` 里记一行，方便以后合并上游。
- `tools/mock-host.mjs`：假宿主，不用平台也能开发；`tools/shots.mjs`：无界面 Chrome 截图；`tools/check-base.mjs`：多维表格的自测；`tools/check-doc.mjs`：文档的自测（导入 Word 时认标题、粘贴带图的内容时取出图片）；`tools/check-sheet.mjs`：表格的自测；`tools/check-survey.mjs`：问卷的自测。

## 页面怎么写

1. `const s = await openSession()`（React 里用 `mount` / `useSession`）。`s.doc` 是内容和权限，`s.readonly` 为真时不能改。
2. 内容变了就 `s.markDirty(() => ({ content, plain }))`，会话停下来 1.5 秒后自动保存；`plain` 是给搜索和 AI 用的纯文本，按自己的结构生成，兜底用 `plainOfJson`。
3. 版本冲突（别处改过）默认提示并刷新；要更好的处理用 `s.onConflict`。
4. 宿主的消息用 `useHost((m) => …)` 收：`theme` 已由会话处理（`html[data-theme]`，样式里的变量会跟着变），`export`（格式见 `EXPORTS`）、`insert`、`readonly`、`command`、`flush` 由各编辑器处理。导出用 `s.download(blob, 文件名)`。表示状态的消息（`comments`、`comment-focus`、`comment-pending`）可能在组件挂上之前就到了，挂上时用 `s.lastHost(type)` 补上。
5. `s.doc.importFile` 有值时表示这份内容刚从文件导入、还没转换：下载它（`s.client.assetUrl(id)`）、转换成本格式、保存，再调 `s.client.imported()`，并 `s.send({ type: 'imported', title })`。
6. 图片等附件用 `s.client.upload(file)`，得到带令牌的地址。
7. 标题由宿主显示和修改，编辑器不画标题；宿主发 `title` 消息时同步到自己的状态（幻灯片等会把标题写进内容的格式需要）。
8. 界面文字跟宿主的界面语言（地址参数 `ui`，`shell/i18n.ts` 的 `lang` / `pick`；外壳自己的字在那里的 `ST`）：问卷已经是五种语言（`survey/i18n.ts`，2026-11-04 巴西同事用葡语界面时问卷全是中文），新写的界面文字照它的做法写成五种语言，别的格式还是中文、以后逐个改（文档 2026-11-10 新加的「AI 识别目录」、2026-11-11 的粘贴图片在 `doc/i18n.ts`；多维表格 2026-11-10 新加的字段类型、数据表、筛选、导入在 `base/i18n.ts`，更早的还是组件里的中文）；文字不写进 CSS 的 `content`（用 `attr(data-…)`）。类名沿用 `base.css`（`.btn`、`.tt`、`.dtool`、`.input`、`.select`、`.chip`、`.card`、`.tbl`、`.modal` 等；原型里各格式的样式 `.sh-*`、`.bs-*`、`.sv-*`、`.mn-*`、`.wb-*`、`.fl-*`、`.fv-*` 也都在）。深色主题靠变量，不写死颜色。手机宽度（390px）也要能用。
9. 注释用中文，说明「为什么」。不新增依赖；确实需要时在报告里说明，不要自己 `npm install`。（2026-11-10 用户同意加了 `@zxing/library`：多维表格的条码字段要在 iPhone、Windows 上也能扫码。2026-12-15 用户同意加了 8 个 Univer 官方开源插件，表格照 Lark 补功能用；版本写死和核心一样，不能写 `^`，不然会装进两套 Univer。）
10. 评论（现在是 doc、sheet）：`mount(…, { comments: true })` 让 `ready` 带上能力标记；宿主发过 `comments`（哪怕是空数组）才显示评论入口。评论绝不能改内容（不写样式标记、不改格子、不调保存），只读的人也要能评论。锚点格式见 `protocol.ts` 的 `CommentAnchor`，各编辑器的做法见各自的 `README.md`。

## 内容格式（content 的 JSON）

| 格式 | content | plain |
|---|---|---|
| doc | Tiptap JSON `{ type: 'doc', content: [...] }`，节点集合见 `src/doc/schema.ts` | 各节点文字按段落拼 |
| sheet | Univer 的 `IWorkbookData`（`univerAPI.getActiveWorkbook().save()` 的结果） | 每个工作表每行的格子值 |
| slides | PPTist 的 `{ title, theme, slides, viewportSize, viewportRatio }` | 每页的文字元素 |
| base | `{ tid, name, fields: Field[], records: { id, v: Record<fieldId, value>, ct, ut, cb, ub, imgs?: 文本字段里贴的图片 }[], views: View[], tables?: 第二张起的数据表[] }`；字段类型 29 种（文本、单选、多选、人员、群组、日期、附件、数字、复选框、链接、公式、查找引用、流程、按钮、自动编号、电话、邮箱、地理位置、条码、签字、进度、货币、评分、双向 / 单向关联、创建人、修改人、创建时间、修改时间），见 `src/base/README.md` | 每条记录的值按字段拼；几张表时每张前面一行【表名】 |
| survey | `{ desc, att?: Att[], qs: Question[], set: { anon, once, due } }`，题目也可以带 `att`（附加的文档）；答卷不在 content 里，走 `responses` 接口 | 题目、选项和附件名字 |
| mind | `{ root: 节点, layout, theme, mode: 'map' \| 'outline' }`，节点是 simple-mind-map 的 `{ data: { text, … }, children }` | 所有节点的文字 |
| board | `{ elements, appState: { viewBackgroundColor, … }, files }`（Excalidraw 的序列化结果，appState 只留和内容有关的字段） | 文字元素 |
| flow | X6 的 `graph.toJSON()`：`{ cells }` | 节点文字和连线标签 |
| file | `{}`；文件本身在 `s.doc.file` | 由宿主按文件类型提取 |

空内容一律是 `{}`：每个编辑器打开时发现 `content` 没有自己要的字段，就按空内容初始化。

## 验证

- `npm run typecheck`
- `npm run build:one -w apps/editors -- <格式>`（只构建一个入口到 `dist-check/`，验证完删掉）
- 多维表格不碰界面的那部分（内容模型、公式、关联和查找引用、导入 Lark）：`node --experimental-strip-types tools/check-base.mjs`（Node 22.15 以上），最后一行是「全部通过」
- 表格不碰界面的那部分（数据工具的算法、多人合并、Excel 带样式的导入导出）：`node --experimental-strip-types tools/check-sheet.mjs`，最后一行是「全部通过」
- 问卷不碰界面的那部分（附加文档的内容模型）：`node --experimental-strip-types tools/check-survey.mjs`，最后一行是「全部通过」
- 文档导入 Word 时认标题（`doc/headings.ts`）、粘贴带图的内容时从 RTF 和 data: 地址里取图片（`doc/images.ts`）、表格行列的插入 / 删除 / 挪位置（`doc/tableops.ts`）：`node --experimental-strip-types tools/check-doc.mjs`，最后一行是「全部通过」
- `node tools/mock-host.mjs` 起假宿主（5180 端口），再 `npm run dev`（5174），打开 http://localhost:5180/host.html?kind=<格式> 就能在假宿主里用编辑器；`node tools/shots.mjs <截图目录> <计划.json>` 截图检查。
