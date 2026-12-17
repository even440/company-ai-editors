# Company AI 编辑器

Company AI 协作平台的在线编辑器，覆盖九种格式：文档、表格、幻灯片、多维表格、问卷、思维笔记、画板、流程图和上传文件的预览。它是一组独立部署的静态页面，宿主（平台）用 iframe 打开某一种编辑器，内容的读写走宿主提供的接口。平台本体不在这个仓库里。

许可证：AGPL-3.0（见 LICENSE）。幻灯片编辑器基于 [PPTist](https://github.com/pipipi-pikachu/PPTist)（AGPL-3.0），其余格式基于 MIT / Apache-2.0 的库，见 NOTICE.md。

## 目录

| 目录 | 内容 |
|---|---|
| `packages/bridge` | 编辑器和宿主之间的约定：地址参数、接口、postMessage 消息、自动保存。宿主侧可以照着 `src/protocol.ts` 自己实现，不需要引用它 |
| `apps/editors` | React 多页面应用：`doc` 文档（Tiptap + Yjs 协同）、`sheet` 表格（Univer）、`base` 多维表格、`survey` 问卷、`mind` 思维笔记（simple-mind-map）、`board` 画板（Excalidraw）、`flow` 流程图（AntV X6）、`file` 文件预览 |
| `apps/slides` | 幻灯片：PPTist 的 fork，改动集中在 `src/cai/`（读写内容、主题、和宿主通信） |
| `dist/` | 构建产物：`dist/<格式>/index.html`，宿主把它当静态文件发布在 `/editors/` 下 |

## 开发

```bash
npm install
npm run dev          # apps/editors，http://localhost:5174/editors/<格式>/
npm run dev:slides   # apps/slides，http://localhost:5175/editors/slides/
npm run build        # 全部构建到 dist/
npm run typecheck
```

页面要带参数才能打开内容：`?doc=<内容编号>&token=<编辑令牌>&api=<宿主地址>`，可选 `theme=light|dark`、`mode=edit|read|fill`。编辑令牌由宿主签发，只对一份内容、一个人、一段时间有效。

## 和宿主的约定

见 `packages/bridge/src/protocol.ts`：

- 接口：`GET/PUT/PATCH {api}/api/v1/editor/doc`、`POST …/presence`、`POST …/asset`、`GET …/asset/:id`、`GET …/directory`、`GET …/groups`（多维表格的群组字段用：当前成员在的群 `mine: true`，加上这份内容里已经填着的群的名字 `mine: false`；没有这个接口时编辑器当作一个群都没有）、`POST …/notify`（多维表格的按钮「发消息」：`{ users, groups, text }`，宿主以当前成员的名义发）、`POST …/outline`（文档的「AI 识别目录」：`{ lines: [{ i, t, f }], before }` 是正文里按顺序排的短段落，宿主用自己的模型认出哪些是标题，回 `{ items: [{ i, level }], mock }`；没有这个接口时编辑器提示用不了）、`GET/POST …/responses`、`POST …/collecting`，都用 `Authorization: Bearer <token>`。
- 附加文档接口（问卷用，宿主可以没有，没有时返回 404、只能上传文件）：`GET …/docs?q=` 选文档（空的给最近打开的，也认粘贴的链接），`GET …/docs?ids=` 问附加着的那几份的现状。约定见 `apps/editors/src/survey/README.md` 的「附加文档」。
- 工作流接口（多维表格用，宿主可以没有，没有时返回 404）：`GET/POST …/flows`、`PUT/DELETE …/flows/:id`、`GET …/flows/:id/runs`、`POST …/flows/:id/run { rid?, button? }`。定义的格式和「由宿主执行」的约定见 `apps/editors/src/base/README.md` 的「工作流」。
- 消息：编辑器 → 宿主 `ready / title / saving / saved / dirty / conflict / collab / present / error / navigate / request / exported / export-failed / imported / selection / comment-new / comment-open / comment-orphans / comment-moved`；宿主 → 编辑器 `theme / title / insert / export / readonly / command / focus / flush / remote / comments / comment-focus / comment-pending`。
- 评论（文档、表格）：`ready` 里带 `comments: true`。编辑器只管选范围、生成锚点（`CommentAnchor`，宿主原样保存的不透明 JSON）、画高亮、报点击和找不到的锚点；评论串、回复、@ 提到、通知都在宿主。加评论不改内容，只读的人也能评论。
- 文档格式的实时协同连到宿主的 `ws(s)://…/ws/collab/<编号>?token=…`，协议和 y-websocket 相同。
- 别的格式（表格、多维表格、幻灯片、思维笔记、画板、流程图、问卷）几个人同时开着时，别人保存后几秒内合并进来（2026-11-27，用户：「两人同时在编辑的时候看不到对方编辑的结果」）：宿主知道服务器上有了新版本（平台靠 `docs.update` 推送）就发 `{ type: 'remote', version }`；编辑器装好内容后调 `s.live({ snapshot, apply, busy })`，会话取最新内容，按「上次和服务器一致时的内容 / 自己现在的 / 服务器上的」三方合并（`packages/bridge/src/merge.ts`：对象逐个键合并，带编号的数组按编号对齐，两边改了同一处以自己的为准——自己的之后会保存），再交给 `apply` 换上。保存碰上版本冲突（409）也这样合并后重存，不再提示刷新、丢掉改动。按着鼠标、输入法拼字、编辑器说正忙时先等（最多 15 秒；这期间保存往后推，不卡住；宿主发 `flush` 时不等）。各编辑器怎么换内容见各自的 README。

## 内容格式

每种格式的 JSON 由对应编辑器定义，宿主只保存和转发，另外保存编辑器给出的纯文本（搜索和 AI 用）。各格式的说明在 `apps/editors/src/<格式>/README.md`。
