# 表格编辑器（kind = sheet）

基于 Univer 开源版（`@univerjs/presets`、`@univerjs/preset-sheets-*`，见「装了哪些插件」），导入导出用 SheetJS（`xlsx`）加自己写的样式那部分（`xlsx.ts`，用 jszip）。入口 `apps/editors/sheet/main.tsx`，组件在这个目录。

## 内容格式

`content` 是 Univer 的 `IWorkbookData`，也就是 `univerAPI.getActiveWorkbook().save()` 的结果，原样存、原样加载：

```jsonc
{
  "id": "<内容编号>", "name": "<标题>", "appVersion": "1.0.3", "locale": "zhCN",
  "styles": { "hd": { "bl": 1, "bg": { "rgb": "#eaf1fe" } } },   // 样式表，格子用 s 按编号引用（也可以内联对象）
  "sheetOrder": ["sheet-01"],
  "sheets": {
    "sheet-01": {
      "id": "sheet-01", "name": "Sheet1", "rowCount": 50, "columnCount": 12,
      "cellData": { "0": { "0": { "v": "客户", "t": 1, "s": "hd" }, "3": { "v": 36, "t": 2 } }, "9": { "3": { "f": "=SUM(D2:D9)", "v": 196.1 } } },
      "mergeData": [{ "startRow": 0, "startColumn": 0, "endRow": 0, "endColumn": 6 }],
      "columnData": { "0": { "w": 120 } }, "rowData": { "0": { "h": 36 } }
    }
  }
}
```

- 格子 `{ v, t, f, s, p }`：`v` 值，`t` 类型（1 文字、2 数字、3 布尔，布尔的 `v` 是 0 / 1），`f` 公式字符串（带 `=`），`s` 样式，`p` 富文本（Univer 文档结构）。行号列号都从 0 起。
- `resources`：筛选、下拉列表、条件格式、批注、图片、表格样式存在这里，每种一项 `{ id, name, data }`。Univer 自己的 `data` 是一整段 JSON 文字，两个人同时加不同的东西没法合并，所以存进内容前拆成对象、补上编号，装进 Univer 前再拼回去（`resources.ts`）；没内容的不存。链接存在格子的富文本里。
- 图片只存附件编号（`imageSourceType: "UUID"`，`source` 是 `uploadAsset` 给的编号），不存 base64（`images.ts`）。
- 空内容 `{}`：打开时建一个空工作簿（一张 Sheet1，200 行 26 列）。
- 打开时每张表补到至少 200 行 26 列，列加起来没有屏幕宽的接着补到铺满（`convert.ts` 的 `withRoom`）：只多出空的行列，不算改动，下次有别的改动时一起存下。
- `plain`：每个工作表每一行的非空格子按制表符拼、行间换行；多张表时每张表前加一行 `【表名】`。上限 5 万字。

## 改动检测与保存

监听 Univer 的 `CommandExecuted` 事件，只把类型为 MUTATION、编号以 `sheet.mutation.`、`sheets.mutation.`、`data-validation.mutation.` 开头的命令当成改动（选区、滚动、激活工作表都是 operation，不算；单元格编辑器内部的 `doc.mutation.*` 和公式引擎的 `formula.mutation.*` 也不算）。另外排除几个不改内容的 mutation：`empty`、`set-worksheet-row-auto-height`、`mark-dirty-filter-change`、`set-worksheet-permission-points`、`data-validation-formula-mark-dirty`、`toggle-note-popup`。工作簿刚建好的 0.8 秒内 Univer 自己跑的 mutation 也忽略。改动后 `s.markDirty(() => ({ content: save(), plain }))`，会话停下来 1.5 秒后保存；保存时把工作簿的 `name` 换成当前标题。

## 界面上和 Univer 默认不一样的地方

- 工具栏和「开始 / 公式 / 视图」靠左排（`sheet.css`）：Univer 默认居中，宽屏上左上角空一大块。
- 查找替换（2026-11-27，用户：「表格格式，快捷键 command+f 不可搜索」）：加了 Univer 开源的 `@univerjs/preset-sheets-find-replace`（Apache-2.0，版本和核心一样 1.0.3），⌘F / Ctrl+F 打开「查找」，面板里「替换 / 高级查找」能替换、选查找范围（当前子表 / 整个工作簿）。格子画在画布上，浏览器自带的查找找不到，所以要它；快捷键只在焦点在表格里时有效（刚打开没点过表格时 ⌘F 还是到浏览器）。只读时替换被工作簿权限挡住（提示「替换失败」，格子不变）。
- 合并单元格以后字在合并出来的格子里左右、上下居中（Univer 默认靠下，几行高的合并格子里字贴在最底下）：
  - 在表格里点合并（全部 / 垂直 / 水平）：`merge.ts` 经 `SheetInterceptorService.interceptCommand` 给合并命令加一条「左上角那格设成居中」的改动，和合并是同一步，撤销一次一起退回；
  - 导入的文件、以前存下的内容：`convert.ts` 的 `centerMerged` 在打开时补上（同样不算改动）；
  - 两处都只补没设过的方向，特意设过靠左、靠上的不动。

## 只读

`s.readonly` 为真（权限是 read / respond，或地址参数 `mode=read`）时 `workbook.setEditable(false)`，Univer 禁止编辑、工具栏按钮置灰，表格上方显示一条「只读」提示。宿主发 `readonly` 消息时同样切换，并写回 `s.doc.readonly`，这样会话的 `markDirty` 也会跟着停。

## 宿主消息

| 消息 | 处理 |
|---|---|
| `export` `xlsx` | `xlsx.ts` 的 `styledXlsx`，带样式，见「Excel 导入导出」。文件名 `<标题>.xlsx` |
| `export` `csv` | 只导当前工作表，带 BOM（Excel 打开中文不乱码）。文件名 `<标题>.csv` |
| `insert` | `text`（或 `html` 转成文字）追加到当前工作表最后一个有内容的行之后：每行一行，制表符分列，纯数字串存成数字；行列不够时自动加 |
| `readonly` | 见上 |
| `title` | 记下新标题，下次保存写进工作簿的 `name` |
| `theme` | 会话处理；编辑器同时调 `univerAPI.toggleDarkMode()`，Univer 自己切深色 |
| `flush` | 会话处理 |
| `command` | 没有 |
| `comments` / `comment-focus` / `comment-pending` | 见「评论」 |

导出后 `s.download(blob, 文件名)`，宿主收到 `exported`。

## 评论

评论串、回复都在宿主；编辑器不装 Univer 的评论插件，只管选格子、画标记、报点击和找不到的锚点。加评论**不改格子、不保存**，只读的人也能评论。宿主发过 `comments`（哪怕是空数组）以后才出评论入口。

- **怎么评论**：右键菜单最后的「评论」（格子、行头、列头的右键菜单都有）、底部工具条上的评论图标、Ctrl+Alt+M（Mac 上 ⌘+⌥+M，在捕获阶段拦下来，格子编辑器里也能按）；只读时 Univer 的右键菜单不出来，只读提示条右边有「评论」按钮。评论的是当前选区（区域取活动的那一片），发 `comment-new`。
- **锚点**（`SheetCommentAnchor`）：`sheetId`、`row` / `col` / `endRow` / `endCol`（从 0 起、含两端）、`quote`（区域里格子的显示文字，格子之间制表符、行之间换行，最多读 50 行 26 列、500 字）、`sheetName`（只给宿主显示）。
- **标记**：未解决的评论在区域左上角那格的右上角画一个黄色小三角（Univer 的格子标记，经格子内容拦截器加上，Style 类拦截器不影响取值和保存）；当前评论的三角更大、颜色更重，并用区域高亮框出整片；评论框开着时的范围用虚线框。点有三角的格子（合并格子按主格子算）发 `comment-open`，同一格有几条时取区域最小的。`comment-focus` 会切到评论所在的工作表，格子不在眼前时滚过去。
- **行列变化**：这次会话里插入、删除行列时锚点跟着挪（区域被删掉一部分就缩小），停下来 1 秒后发 `comment-moved`（新锚点），宿主可以用它更新保存的锚点；不处理的话下次打开回到原来的行列号。宿主重发同一个锚点时沿用这边挪过的位置。拖动行头移动行列、剪切粘贴格子不跟。
- **找不到**：整片行列被删、工作表被删、行列号超出表格范围、锚点不是表格的，报 `comment-orphans`（收到 `comments` 后总报一次，之后有变化才报，约 1 秒防抖）。

## 导入

`s.doc.importFile` 有值时：用 `s.client.assetUrl(id)` 下载，SheetJS 解析（xlsx / xls / csv），转成 `IWorkbookData`：

- 值和类型、公式、合并、隐藏的工作表、链接、批注、定义的名称由 SheetJS 读（`convert.ts` 的 `fromSheetJS`）；
- xlsx 的样式、行高列宽、冻结、下拉列表、条件格式、筛选由 `xlsx.ts` 的 `readExtras` 读出来盖上去，读坏了只丢样式、内容照样进来。csv 和老的 xls 没有这一步；
- 行数在数据基础上多留 20 行、列多留 4 列（至少 200 × 26）；合并的格子没设过对齐的居中。

转换后立刻保存，再 `await s.client.imported()`，并发 `imported` 消息。解析失败就按空内容打开，提示并发 `error`。

## 文件

- `SheetEditor.tsx`：组件，Univer 实例、改动检测、宿主消息、导入流程。
- `plugins.ts`：装哪些 Univer 插件、工具栏上哪些按钮带字；`locales/`：Univer 界面文字的五种语言，按需加载；`i18n.ts`：自己写的文字。
- `tools.tsx`：Univer 没有现成按钮的工具和它们的弹窗；`clean.ts`：里面的纯算法。
- `resources.ts`：插件数据的拆开和拼回；`images.ts`：图片上传和显示。
- `convert.ts`：空工作簿、纯文本、SheetJS 转成 `IWorkbookData`、csv 导出、打开时补行列和合并格子居中。
- `xlsx.ts`：xlsx 的样式那部分，导出和导入；`xml.ts`：最小的 XML 解析器。
- `merge.ts`：点合并时一起居中。
- `sheet.css`：外围样式（只读提示、导入遮罩、深色和手机宽度）、工具栏靠左。Univer 自己的样式从 `@univerjs/preset-sheets-core/lib/index.css` 引入。

## 已知限制

- 没有协同编辑，多人同时改走版本冲突（会话默认提示并刷新）。
- 公式在主线程算（没有配 worker），几万个公式以上会卡。
- 导入导出 xlsx 不带图片、图表、「套用表格格式」的表格、页面设置。
- 图表、数据透视表、迷你图不在 Univer 开源版里，没有。

## 别人的改动合并进来（2026-11-27）

几个人同时开着时，别人保存后几秒内合并进来（会话的 `live`，见仓库 README）。`live.ts` 比合并好的内容和现在的工作簿：
- 只有格子变了：按格子先清再写（`sheet.mutation.set-range-values`，标 `fromCollab`），不进撤销记录、不算自己的改动，选中、滚动、正在看的工作表都不动；公式照常重算。样式编号换成样式本身再写（两边样式表编号可能不一样）。
- 行列数、行高列宽、合并、工作表增删改名、冻结这些也变了：整个工作簿重建（撤销记录清空），恢复当前工作表、选中区域、滚动位置。两人屏幕宽度不同时补的空列数不一样，第一次合并通常会走重建。
- 格子里正在打字（`isCellEditing`）时先等，回车以后再合并。
- 第一次装好、Univer 自己的改动跑完（0.8 秒）以后才接上，这时的样子算和服务器一致。

## 右键菜单里的合并单元格（2026-12-10）

用户：「在线表格没有合并单元格功能」（截图是选中一片格子点右键）。合并一直在「开始」工具栏上，但只是一个没有字的图标；现在格子的右键菜单里「插入」「删除」那一组多一项「合并单元格」，展开是全部合并、垂直合并、水平合并、取消合并（`merge.ts` 的 `mergeInContextMenu`），走的是工具栏那几条命令，合并后居中、撤销都一样。

## 装了哪些插件、加了哪些工具（2026-12-15）

用户：「我们的文档功能缺失严重，请参考 lark 补充完善」「先优化表格」。照着 Lark 表格的菜单逐项对过。

- 插件（`plugins.ts`，都是 Univer 官方开源插件，Apache-2.0，**版本要和核心一模一样**，写死 1.0.3，升级时一起升）：查找替换、筛选、排序、数据验证（下拉列表、复选框、日期）、条件格式（含数据条、色阶、图标集）、链接、图片（浮动 / 单元格）、批注、表格样式。
- 自己写的（`tools.tsx`）：删除重复项、高亮重复值 / 清除、分列、清理空格、文本转数字（「数据」页签和右键「数据工具」）、行列转置粘贴（右键「选择性粘贴」）、高亮所在行列（「视图」，只记在这台设备上、不进内容）。改格子都走 Univer 的命令，撤销一次退回；几步合成一次撤销用 `beginUndoRedoGroup(…, 'append')`，不要用 `__tempBatchingUndoRedo`（它合起来以后退的顺序是反的）。
- 工具栏改成两排、带字（`ribbonType: 'grid'`）。Univer 的界面文字跟着平台的语言走。
- 只点了一格就用工具时，扩到连着有内容的一整片，上面合并成一格的大标题不算。
- 只读时这些工具点了只提示，不改。

## Excel 导入导出（2026-12-15）

`xlsx.ts`。原来只带值、公式、数字格式。现在两个方向都带：字体、字号、粗斜体、下划线删除线、字色底色（含主题色深浅）、边框、对齐、换行、旋转、缩进、行高列宽、整行整列的样式、冻结、网格线、工作表颜色、缩放、链接、批注、定义的名称、下拉列表和数据验证、条件格式、筛选条件和筛掉的行。

- 导出时文件外壳、合并、链接、批注让 SheetJS 写，格子和样式表自己写，别的插进工作表的 XML——各段先后顺序是规定死的，放错了 Excel 会说文件坏了。
- 下拉列表的选项里有逗号、或者加起来超过 250 个字，Excel 的公式放不下，放到最后一张隐藏的工作表 `_options` 里引用过去。多选下拉、复选框 Excel 没有，导出成普通下拉列表。
- 图标集只有 Excel 老写法里有的几套能导出（星星、三角、方格三套不能）。
- 自测：`node --experimental-strip-types tools/check-sheet.mjs [导出的文件存到哪里]`。
