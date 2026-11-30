# Papereader · 保留原版式的学术阅读助手（v1.0.1）

> 版本：**1.0.1**。核心原则：**不重排论文，只叠加交互**。视觉层始终是 pdf.js 渲染的原始 PDF 页面；文字选择、引用跳转、批注高亮、图片查看全部由透明 TextLayer + 坐标 Overlay 完成。
>
> 完整构建过程见 [BUILD_PROCESS.md](BUILD_PROCESS.md)；面向普通读者的项目介绍见 [PROJECT_INTRO.md](PROJECT_INTRO.md)。

## 运行

推荐通过 HTTP 打开（pdf.js 的独立 Worker 需要同源 HTTP，`file://` 下会回退到 CDN Worker）：

```bash
# 方式 A：零依赖 Node 静态服务器
npm start          # 等价于 node server.js
# 打开 http://127.0.0.1:4173/

# 方式 B：Python
python -m http.server 4173 --bind 127.0.0.1
# 打开 http://127.0.0.1:4173/
```

不要用 `file://` 双击打开作为正式验收方式：`vendor/pdfjs/pdf.min.js` 可以加载，但本地 Worker 在 `file://` 下受同源限制，代码会回退 CDN Worker（无网络时渲染失败）。

## 立即体验

首次打开会自动加载内置 **5 页复杂版面示例**（内容全部标注为示例/占位，不是真实论文）：

- p1：期刊页眉 + 双栏正文 + 右侧浮动 Highlights
- p2：Box 1 + 跨页 Glossary（上半）+ 全宽 Figure 2（上半）
- p3：Figure 2 下半 + 在后页出现的图注 + Box 2 + Glossary（下半）+ 公式隔离
- p4：References Set 1（18 条，逐条 bbox）
- p5：References Set 2（与 Set 1 完全重复，用于去重/折叠演示）
- 复合引用 `[2-8,13-18]`、低置信 `[14]`、未匹配 `[19]`、一个原生 Link 链接

建议操作顺序：

1. 点击正文中的 `[2-8,13-18]` → 看复合目标列表 → 选一条跳到参考文献 → 底部「返回引用处」。
2. 在正文选中一段文字 → 统一操作框：翻译 / 词库 / 批注（颜色）/ tag 书签。
3. 点击第 2/3 页全宽图 → 右侧「笔记」显示跨页图的 2 个裁剪部分和图注。
4. 打开「重复文献」开关，翻到第 5 页看重复参考文献折叠遮罩。
5. 引用弹层「修正引用」→ 编辑目标编号，或「划选位置」后在原文选取正确位置。开发者可加 `?debug=1` 查看来源/置信度/校准信息。
6. 左侧文献库「导入本地文件夹」→ 选择目录并确认后，文件夹第一层的 PDF / TXT / Markdown 会导入并保持双向同步。
7. 工具栏「并排对照」→ 左侧过滤后的原文、右侧整篇译文双栏阅读；「仅译文」→ 同一份整篇译文铺满主区。两种模式共享 `__document__` 缓存，切换不重复请求。所有 AI 输出均标注「AI 生成，请核对原文」。
8. 拖拽左右栏之间的分割线调整栏目宽度；放大 PDF 后使用横向滚动条查看页面左右边缘。
9. 上传真实 PDF：未配置本地服务时使用浏览器解析，复杂版面请核对识别结果；开发者可用 `?debug=1` 查看调试视图。

## 目录结构

```
index.html                      HTML 外壳（只放结构，不放大段逻辑）
css/
  base.css                      设计变量 / 通用控件
  layout.css                    顶栏 / 三栏骨架 / 响应式抽屉
  library.css                   左栏文献库 / 目录 / 词库
  reader.css                    三层页面容器 / 高亮 / 热区 / 原阅读区
  panels.css                    右侧四项目
  popovers.css                  选中操作框
  debug.css                     开发者调试视图（默认隐藏）
  modals.css                    弹窗 / 搜索 / 设置 / Toast
  extra.css                     模块化新增：分割线、悬浮窗、横向滚动、返回条、拾取条等
vendor/pdfjs/                   pdf.js 3.11.174（本地化；Apache-2.0）
vendor/katex/                   KaTeX 0.16.11 + auto-render（本地化；MIT）
vendor/marked/                  marked 12.0.2 + DOMPurify 3.1.6（本地化；MIT / Apache-2.0）
vendor/dict/                    ECDICT 学术子集 65k 词头（MIT）+ FreeDict 备用词库（CC-BY-SA 3.0）+ 生成脚本
js/
  core/runtime.js               命名空间 / EventBus / 状态 / 工具 / 错误兜底
  core/storage.js               localStorage + IndexedDB + 领域存储入口
  core/pdf-text.js              Helvetica 度量 / PDF 换行 / 转义
  core/pdf-validate.js          %PDF- 文件头 / HTML / JSON / 乱码完整性校验
  core/types.js                 Block 类型常量 / 置信度阈值
  core/coord.js                 坐标换算 / mergeRects / 旋转缩放
  core/document-model.js        Document→Page→Block 消费段 / 引用去重 / 结构化标记映射
  sample/sample-layout.js       5 页复杂版面示例的结构化数据
  sample/sample-pdf.js          最小 PDF 写入器（真实 PDF，可被 TextLayer 选择）
  services/text-flow.js         TextLayer 文本流重组 + 字符→textNode 偏移映射 + Range 还原
  services/text-snap.js         TextLayer span 吸附（基于 TextFlow / Range.getClientRects）
  services/pdf-viewer.js        PDFViewer：canvas + TextLayer + 页面懒渲染 + 渲染/滚动时序闸门
  services/selection-service.js SelectionService：选区、跨页拆分、高亮/批注/书签
  services/overlay-manager.js   OverlayManager：引用/图片/参考锚点/公式/遮罩
  services/citation-service.js  CitationService：数字 refMap、author-year 字典校验、复合引用、跳转/返回、人工修正
  services/metadata-service.js  MetadataService：author/heading 结构优先 / 字号众数与位置兜底 / 图表型+补充材料分类 / bbox 过滤
  services/parse-service.js     两段式解析：Docling/MinerU/GROBID + 浏览器降级 + 原生链接（不再猜公式）
  services/ai-service.js        AI 基础层：OpenAI 兼容流式输出、Markdown/KaTeX、全文 RAG、AI 文献推荐、Mock 回退
  services/image-service.js     图片裁剪侧显 / 跨页图组 / 快照展示、下载与保存
  services/snapshot-service.js  视口/框选快照：Canvas 拼接、边界自动滚动、跨页长截图
  services/search-service.js    双轨检索：arXiv/Crossref/S2 + CORS 代理 + AI 推荐二次校验 + Unpaywall/OpenAlex OA + 后端 PDF 代理
  services/translation-service.js 翻译唯一数据层：整篇源文构建/图注跳过/图片占位/分段请求/单一 __document__ 缓存
  services/dictionary-service.js 中英词典：ECDICT 学术词库 + 词形回退 + 学术优选释义 + AI 轻量词条
  services/figure-link-service.js Figure / Figure S / Table S 正文引用 → 图注/表格/版块跳转
  services/toc-service.js       目录聚合（Outline / heading / 物理字号 / 图表型文档图注目录、手动目录）
  services/reference-link-service.js 参考文献 DOI/URL 提取 + TextLayer Range 吸附外链
  services/formula-layer.js     独立公式层（只消费后端 type=formula；canvas bbox 裁剪优先，KaTeX 等比兜底）
  services/library-service.js   文献库 / 文件夹 / 导入 / 检索 / 导出
  services/folder-sync-service.js 本地文件夹 ⇄ 文献库双向同步（目录句柄 / 扫描 / 写入 / 删除）
  ui/*.js                       工具栏、文献库、四项目、选中操作框、引用弹层、
                                三栏分割线、可拖拽悬浮窗、对照视图、调试视图、设置/帮助、Toast
  ui/draggable-widget.js         通用可拖拽悬浮窗
  ui/translation-view.js         翻译三态视图：off / side-by-side / translation-only；后两者共享整篇译文
  ui/ai-translation-widget.js    选中文本翻译：长选区优先读取整篇译文段落缓存，否则 AI 语境翻译
  ui/image-lightbox.js           非模态图片悬浮窗（标题栏平移 / 内部滚动 / 图片滚轮缩放）
  ui/search-panel.js            左栏双轨检索 UI（路由提示、来源切换、结果卡片）
  ui/accordion.js                侧栏通用手风琴（max-height，不影响阅读区尺寸）
  ui/splitters.js                三栏宽度分割线
  ui/toc-panel.js                目录树 / ScrollSpy / 目录闪烁定位
  app.js                        App：装配服务与 UI、打开/关闭/持久化/自检
  boot.js                       启动入口
```

## 三层架构与坐标流

```
canvas（原版视觉）
   ↑ pdf.js 按 viewport 渲染；annotationMode:0 禁用原生 Link 注释
TextLayer（透明 span）
   ↑ 与 canvas 共用 viewport；原地选择/复制/搜索
Overlay（交互）
   ↑ 根容器 pointer-events:none；只有热区 auto
```

- 解析结果 bbox 使用**页内点坐标、top-down**（`{x,y,w,h}` + 页面尺寸）。MinerU 的 0–1000 归一化坐标在 ingest 时还原。
- 高亮/选区持久化为 **PDF bottom-up 矩形数组**（`[x1,y1,x2,y2]`），通过 `viewport.convertToViewportRectangle()` 重算；缩放/旋转时重建页面与 Overlay，**不**用 CSS transform 缩放宽高。
- 引用/图注的引擎 bbox 不直接绘制：先按文本/bbox 在 TextLayer 中找真实 span，再用 `getBoundingClientRect()` 吸附。失败则降级为 bbox-intersection 或 none，并在调试视图标出。
- 点选态高亮合并：`mergeRects` 按行分组、合并重叠/极小间隙、过滤 <2px 碎块；配合 `mix-blend-mode:multiply` 避免颜色加深。

## 引用管线

1. **原生链接**：`page.getAnnotations()` 只提取坐标/URL/内部 dest 用于调试；pdf.js 的原生 Link 绘制被 `annotationMode:0` 止住。原生链接没有 refMap 目标，因此**绝不生成交互热区**。参考文献区的 DOI 链接同样不生成密集热区，由 refMap 负责引用路由。
2. **GROBID**：设置 `http://localhost:8070/api` 后，POST `processFulltextDocument`，携带 `teiCoordinates=ref,biblStruct`；解析 TEI `biblStruct` 与 `ref[type=bibr]`。
3. **TextFlow 文本流**：TextLayer 渲染后按 DOM 顺序拼接整页 `fullText`，为每个字符记录 `{textNode, offset}`，并按 span 几何间距补空格/换行；不再直接对碎片 span 的 `innerText` 跑正则。
4. **特征提取 + 字典校验**：在 `fullText` 上提取 author-year（`(Author et al., 2020)`、`&`、`and`、1900–2099）与数字引用（`[1]`、`[1,2]`、`[1–3]`、跨行/空格）；author-year 必须命中姓氏+年份字典，数字必须命中 refMap，未命中绝不生成热区。
5. **Range 还原**：正则只返回 fullText 起止索引 → 通过偏移映射找回真实 textNode → 创建 Range → `getClientRects()` → 转换为 PDF bottom-up 矩形；不向 TextLayer 插入任何标签，不破坏划词。
6. **TextLayer 吸附**：非 TextFlow marker 仍按文本/近似 bbox 搜索最近命中的 Range；调试视图显示 exact / manual / bbox / none。
7. **自检/人工修正**：引用弹层「修正引用」可编辑目标、划选原文位置；开发者模式（`?debug=1`）还可重建 author-year 字典、重新吸附与打印诊断。跨行/跨页无法画全 Range 时，选中文本后用「查引用」走字典反查。
8. **复合引用**：优先整体一个热区，点击列出全部目标；目标按编号去重排序。
9. **参考文献去重**：第一作者 + 年份 + 归一化标题；保留一组，重复组用遮罩折叠（PDF 原文不改）。`refMap` 以显示编号为键，重复编号映射到保留条目。
10. **跳转路由**：滚动到页 → `waitForPageReady`（canvas + TextLayer）→ 按 PDF 坐标重算 → `waitForScrollIdle` 后再闪烁；目录跳转还会用 TextLayer 文本修正 Outline Fit 指向页顶的问题。

## 最新升级（翻译三态 / 整篇共享译文 / 图注精简 / 划词复用）

**1. 翻译入口与唯一缓存**
- 删除工具栏「全文翻译」按钮及旧 `compare-view` 模块；只保留「并排对照」「仅译文」两个视图入口。
- 唯一状态：`off | side-by-side | translation-only`，由 `TranslationService` 统一维护。
- 唯一缓存：`doc.translations.__document__ = { translated, status, mock, error }`；并排与仅译文读取同一对象，翻译完成后两个视图同时可用。
- `off` 会 abort 所有翻译请求、清空译文视图、恢复 PDF；失败会显示接口错误并可整篇重试。
- **API 生效修复**：填写 Base URL + Key 后保存会自动切换 API 模式；旧 Mock 整篇译文会在检测到可用 AI 后清空并重新请求。

**2. 并排对照：原文 / 整篇译文**
- `#translationSplitView` 左栏为过滤后的原文，右栏为整篇 Markdown 译文；两栏各自 `overflow:auto`，独立滚动。
- 右栏不再按段落生成译文卡片，也不再出现「重试本段」；与「仅译文」共用同一个 `__document__` 译文。
- 进入 side-by-side 时调用 `PDFViewer.suspendCanvas()` 卸载 PDF 页面 DOM 与 canvas，并隐藏 `#pdfViewer`。
- 左右栏都从同一份 `buildDocumentSource()` 结果生成，图注等被跳过的内容不会在原文栏出现。
- 不渲染 Overlay 翻译色块，避免任何透明层遮挡文本。

**3. 仅译文：整篇直接投交 AI**
- `#translationOnlyView` 是 `#readerSplit` 的兄弟节点，不是弹窗或侧栏。
- `TranslationService.buildDocumentSource()` 按 Block 顺序生成整篇源文，`startDocument()` 直接请求 AI，Markdown 回答贴入主视图。
- 长文仅在 token 超限时按自然段切块，返回按顺序拼接；不使用 `[Block_n]` 定位。
- 与并排模式共享请求与缓存；运行中切换模式不会 abort、不会重复请求，完成后两边显示同一份译文。
- 页面切换时同样卸载 PDF canvas；失败显示重试整篇翻译，切回 off 时 abort。

**4. 图注精简与视觉占位**
- `caption` / `tableCaption` 不进入翻译 Prompt，也不在并排原文栏显示。
- `figure/image/table/formula` 不再翻译块内文字，只写 `[此处有插图 · 第 N 页]`、`[此处有表格 · 第 N 页]`、`[此处有公式 · 第 N 页]`。
- 标题按 Markdown `#` 层级保留；`sidebar/box/glossary` 保留【侧边栏】标签，脚注保留【脚注】标签。
- 页眉、页脚、页码、journalMeta、参考文献条目继续排除。

**5. 共享与更新**
- `TRANSLATION_DOCUMENT_UPDATE` 携带同一个 `entry`；当前视图实时刷新，切换到另一模式时直接从该 entry 渲染，不等待新请求。
- 设置中的 AI Base URL / Key / 模型变化会 abort 当前请求并重新排队；旧 Mock 结果自动失效。

**6. 划词复用整篇译文**
- 整篇翻译 Prompt 增加内部 `[Block_<id>]` 锚点；显示前由 `stripAnchors()` 剥离，用户看不到标记。
- 翻译完成后把各段译文写入 `entry.segments[blockId]`；图注、页眉页脚等未翻译块没有 segment。
- 选中较长文本（约 ≥30 个汉字 / ≥14 个英文词 / ≥80 字符）时，先按 `selection.anchor.paragraphId` 查整篇译文；覆盖率达到 35% 或选区足够长时直接显示段落译文，并标注「整篇译文缓存 · 未新增 AI 请求」。
- 跨段选区会继续匹配完整包含在选区中的后续段落；短词、短句、覆盖率过低、旧缓存没有 segments，或 AI 未保留锚点时，自动回退现有 AI 语境翻译/词典。
- 不会为了划词而自动启动整篇翻译；旧版整篇译文需要重新翻译一次才会建立段落映射。

**7. 中英词典 / AI 语境翻译 / 图片窗**
- 「词典查询」：ECDICT 离线学术子集约 65k 词头优先，使用简体中文释义、词形映射和学术优选释义；FreeDict 只在 ECDICT 文件不可用时作为备用；未收录时 AI 轻量 JSON 兜底；总超时约 3 秒。
- 统一 DictEntry `{word, phonetic, meanings, source}`，来源明确标注「词典」。
- 「AI 语境翻译」：用 Block 文本流取选区前后各 50 字符（不跨块），Prompt 要求结合语境解释含义；结果在可拖拽窗口，来源「AI 语境翻译」。
- 关闭 AI 翻译悬浮窗会 abort 当前请求，避免继续消耗 token；整篇翻译切到「仅原文」则继续在后台完成。
- 示例：`phylogenetic` 返回“系统发育的”，`results` 可命中词形映射，`table/figure/reference` 优先显示论文语境释义。
- 图片快照悬浮窗默认 z-index=10015，高于侧栏（60）和顶栏（9999）；窗口宽度/高度与头尾内边距同步收紧，可跨栏移动且尽量少挡阅读区。
- 图片窗拖动不再以屏幕为边界，可将窗口移出视口；双击标题栏回到阅读区中央，Esc 关闭后可重新打开。
- 图片快照/框选截图支持左右 90° 旋转与角度显示；旋转后滚动容器按交换后的宽高布局，「复位」同时恢复 100% 缩放和 0°。

**8. 真实 PDF 碎片与 AI 速度修复**
- 浏览器降级解析在页面中线附近按列切分左右栏，修复双栏文本交错；页眉/页脚阈值提高到 45px，并识别 `Page X of Y`。
- 参考文献标题不再被表格列头抢先命中：选择最后一个后续存在编号条目的 `References`。
- 整篇翻译输入新增：表格状态机（`Table N` 后跳过表格行并输出 `[此处有表格]`）、参考文献/后置材料跳过、版权/通讯信息过滤、长段落 bbox 内短碎片过滤。
- `DOCUMENT_SOURCE_REVISION`：源文规则变化时自动让旧 `__document__` 缓存失效重译。
- 整篇翻译由串行改为 **2 路并发**；同一 PDF 实测 Prompt 从约 61k 字符降到约 40k，chunks 3→2。
- 切到「仅原文」不再 abort，翻译继续后台完成并持久化；重新进入并排/仅译文即可看到结果。切换文献或修改 AI 设置仍会取消。
- 解析层改动不会自动重写已导入的旧文档；需要重新导入一次 PDF 才会使用新的列切分与页眉识别。

**9. 页面修缮（2026-11-26）**
- 调试入口默认全部隐藏：开发者访问 `?debug=1` 或 `localStorage.setItem('pr.debugUI','1')` 才显示原始块、识别调试、引用调试、架构自检、解析质量摘要与 conf/bbox 等诊断信息。
- 默认工具栏只保留用户功能；`原始块 / 调试 / 引用调试 / 架构说明`、`D` 调试快捷键、`默认显示全部原始块轮廓` 均进入开发者模式。
- 「引用关系调试」默认改为「修正引用」：普通用户只看到标记、目标编号、页码、状态与定位/划选/忽略；来源、conf、校准列和自检按钮仅在开发者模式显示。
- 基本信息面板移除「解析质量摘要」、平均置信度、低置信块与内部来源字符串；`元数据来源` 改为“自动识别 / 手动编辑 / 解析服务”，不再默认显示推断算法。
- 文献库隐藏 `元数据:空间` 芯片；`layoutBadge` 只显示“浏览器解析 / 本地解析 / 内置示例”。
- 「重复文献」仅在文档存在重复参考文献时显示；普通 PDF 不再出现空开关。
- 清理技术文案：页面旋转、目录定位、浏览器解析提示、Hero、图片侧显说明不再出现 `Overlay / TextLayer / bbox / Docling` 等实现细节。
- 删除 `#openVocabBtn` 的重复绑定；保留原有词库入口。
- 图片快照/框选截图新增 90° 旋转与角度显示，复位恢复 100% 与 0°。
- 默认页面扫描已无可视“调试 / 推断 / 置信 / 原始块”等界面文案；`?debug=1` 可恢复全部诊断入口；内置自检仍为 57/57。

**10. 本地文件夹双向同步**
- 左侧文献库新增「导入本地文件夹」：选择本地目录后创建对应文件夹，并同步第一层的 PDF / TXT / Markdown。
- 目录句柄保存在 IndexedDB；页面打开时每 8 秒检查一次，并在窗口重新获得焦点/恢复可见时立即检查；网页侧的导入、移入、删除、移出会触发对应本地写入或删除。
- 本地新增/修改 → 导入或更新网页文献；本地删除 → 移除网页文献。网页新增/移入 → 写入本地；网页删除/移出 → 删除本地文件。
- 本地修改同一文件时保留原文献 ID、阅读状态、标签和批注，只替换内容并清空旧译文；同名文件重命名在大小/时间匹配时保留原记录。
- 本地删除、网页删除与移出都会删除对应文件；首次连接前会明确提示这一行为。批注、书签、翻译和阅读进度只保存在网页。
- 需要 Chrome / Edge 的目录访问能力；浏览器会在重启后要求重新授权，文件夹旁会显示「需授权」，点击「同步文件夹」恢复。
- 当前只同步所选文件夹第一层，不递归子目录；子目录中的文件请在下一轮需求中扩展。
- 验证：沙箱目录导入 2 个文本文件；新增文件后变 3；修改本地文件后网页内容、本地大小与修改时间同步；删除本地文件后网页条目移除；网页新建文献写入本地 `Web note.txt`，网页删除后本地文件移除；本地 PDF 也能导入并记录大小/类型；目录句柄刷新页面后仍可读取。内置自检 57/57。

**验证（2026-11-25）**
- 内置自检 **57/57**，新增「全文翻译跳过图注/标注插图」「整篇单缓存 / 双视图共用」「整篇译文锚点与划词缓存」断言。
- Dorcus 真实 PDF：旧解析 324 个正文块（218 个 <60 字符）→ 新解析左右栏分离、42 个页眉识别；翻译源 79 段、约 39.7k 字符、2 个 chunks、2 路并发，表格占位 4 个，参考文献/后置材料不进入 Prompt。
- 划词缓存：stub 整篇翻译保存 85 个段落 segment，显示文本无 `[Block_]`；整段选区命中 `段落 p1-intro`，短选区被拒绝；widget 直接显示缓存内容，`explainTermInContext` 调用数为 0。
- 跨段选区命中 2 个段落；无锚点输出时 segments 为空且译文仍完整显示；图片/表格占位不会被并入上一段 segment。
- 共享缓存：stub AI 下从并排模式启动，运行中切到仅译文，`documentToken` 不变、请求数不增加；完成后切回并排，右栏直接显示同一份译文。
- 后台继续：2 路请求进行中切到 off，`documentToken` 不变、abort 次数 0，最终 `__document__` 状态 done。
- 悬浮窗关闭：延迟 stub 请求在关闭窗口后收到 abort。
- 图注/表格过滤：真实示例的 `caption` 文本未出现在 `documentSource` 与原文栏；源文含 `[此处有插图]` 与 `[此处有表格]`，不含参考文献或表格行。
- 并排：右栏是整篇 Markdown，`.trans-side-block` 译文卡片数为 0；左右栏 `overflow:auto`；PDF 区隐藏且 canvas 已卸载。
- 仅译文：与并排共用 `__document__`；无逐段译文卡片。
- Mock 路径：无 AI 时生成明确标注的整篇 Mock 译文，同样跳过图注并保留图片占位。
- 切到 off：PDF 恢复、翻译视图清空；Overlay root 仍 `pointer-events:none`。
- ECDICT 学术子集：约 65k 词头、33k 词形映射；`phylogenetic/mitochondrial/dataset/table` 等学术语境释义成功；图片窗 z=10015，高于侧栏与顶栏。

## 最新升级（AI 深度检索 / Markdown+KaTeX / RAG / 双模式翻译）

**1. AI 对话式文献查找与防幻觉校验**
- 检索框按钮改为「AI 查找」：用户直接输入自然语言，AI 只返回 `{papers:[{title,authors,year,doi}]}` 纯 JSON；不再先提取关键词再普通检索。
- 前端拿到 AI JSON 后逐条调用真实 Crossref / Semantic Scholar：
  - DOI 优先 Crossref DOI，失败再 S2 DOI；
  - 无 DOI 或 DOI 未命中时用标题检索，按标题相似度 + 年份排序；
  - 只有匹配分数 ≥0.78 才视为已验证，改用真实 API 返回的标题、作者、DOI、URL。
- 未验证条目显示「AI 提供 · 未校验」：没有链接、没有“打开”按钮、禁用保存，AI 声称的 DOI 只作纯文本展示，不能生成 clickable DOI 链接。
- CORS 默认代理与自定义代理继续保留；AI 自身可配置 OpenAI 兼容 Base URL / Key / 模型。

**2. AI 问答 Markdown + KaTeX**
- 本地引入 marked、DOMPurify、KaTeX auto-render，AI 回答支持标题、粗体、列表、表格、代码块、`$...$` / `$$...$$` 公式。
- 渲染流程：marked → DOMPurify 白名单清理 → KaTeX auto-render；禁用 script/style/iframe/img/button 等标签，AI 内容只进入侧边栏 DOM，不进入 Overlay。
- QA 气泡由 `white-space:pre-wrap` 改为 Markdown 容器；代码块、表格、公式均有独立样式。

**3. 全文 RAG Context**
- `AIService.buildAnswerContext()` 使用 `DocumentModel.aiContextBlocks()` 将全文按 Block 顺序拼接，格式为 `[Block_12] p.3 · ...`，按 CJK/英文估算 token，最多约 1 万 tokens。
- 全文上下文放入 system message；当前阅读页、用户划词和问题放入 user message。回答 prompt 要求引用原文时使用 `[Block_N]`。
- 不再只依赖当前页；内置示例自检显示 `全文 43/43 个 Block · 约 2k tokens`。

**4. AI 引用转 PDF 定位**
- `CitationService.jumpToAiReference()` 解析 `[Block_12]` / `[Line 123]`，按 `aiContextBlocks` 的稳定顺序映射到 Block bbox，复用 `goToRegion → 渲染等待 → 闪烁` 流程。
- QA 气泡在 Markdown 渲染后遍历文本节点，将引用标识替换为可点击 `.ai-cite-ref` 按钮；不通过 innerHTML 注入交互，不触碰 PDF TextLayer/Overlay。

**5. 全文翻译过滤与合并（已被整篇翻译取代）**
- 旧的 `buildTranslationGroups()` 逐块合并/回填方案已移除；当前版本使用单一 `__document__` 整篇译文，并排与仅译文共享。
- 图注/表注不再翻译，图片位置仅保留 `[此处有插图]` 占位；详见上方「最新升级」。

**6. 选词翻译双模式**
- 「词典查询」：新增 `DictionaryService`，本地精简词库优先、AI 轻量 JSON 兜底，只返回中英词性/释义，不分析上下文；结果进入独立词典弹窗，可复制/加入词库。
- 「AI 语境翻译」：截取选中词所在句子的前后各两句作为 Context，Prompt 要求结合语境解释该词在此处的含义并翻译；结果进入可拖拽悬浮窗，流式输出，完成时用 Markdown/KaTeX 渲染。
- 实测词典 `evolution` 返回音标与 noun 释义；AI 语境翻译请求上下文包含前后句，流式结果按 Markdown 加粗渲染。

**验证（2026-11-13）**
- 内置自检 **56/56**。
- AI 推荐 JSON stub + 真实 Crossref 校验：真实 DOI 条目可打开/保存，虚构条目标记未校验、无链接、无保存按钮。
- Markdown/KaTeX/DOMPurify：表格、粗体、代码块、公式渲染成功，script/img 被清理；`[Block_2]` 生成可点击按钮并跳转原文。
- 选词双模式与翻译过滤均已用 DOM/服务层断言验证；Overlay 根仍 `pointer-events:none`，AI 内容只存在于侧栏与 floatingLayer。

## 最新升级（作者级联 / 后端 PDF 代理 / AI 服务）

**1. 作者识别级联容错**
- 后端 `author(s)` 字段最优先；其次是首页 `撰文 / By / Author(s): / 翻译 / Translated by` 等角色前缀；再退到标题下方字号窗口；最后才使用长度 5–150、含空格/逗号、无摘要/DOI/邮箱/机构/数字噪声的通用文本兜底。
- 《环球科学》样本作者实测为：`撰文 迪特哈德·陶茨 （Diethard Tautz） 翻译 樊亦非 审校 顾红雅`，规则 `first-page-role-prefix`；作者块不再误取导语。
- 合成用例分别验证后端字段、`By Alice Smith…` 前缀和通用文本兜底三条路径。

**2. 外部 PDF 改走后端代理**
- `server.js` 新增 `GET /api/proxy-download?url=...`：校验仅公网 HTTP/HTTPS、带浏览器 User-Agent、自动跟随 302、限制 80MB；读取后验证 Content-Type/二进制头，不是 `%PDF-` 时返回 **403 JSON**。
- 前端 `SearchService.fetchPdf` 不再直连出版社，固定走可配置的 `downloadProxyUrl`（默认 `/api/proxy-download`），并再校验一次 `%PDF-`。
- 代理失败时保存元数据并弹出「该文献受版权保护或触发人机验证…」窗口，自动复制原始下载链接，同时提供复制/浏览器打开按钮。
- 实测：arXiv PDF 经代理返回 2.2MB `%PDF-`；example.com 的 HTML 被代理以 403 拒绝；SSRF 私网地址 403；非 GET 405。

**3. AI 独立服务与 UI**
- `AIService` 已重构为 OpenAI 兼容流式请求层（SSE、30s 空闲超时、失败回退 Mock），支持翻译、全文 RAG 问答、AI 文献推荐（真实 API 复核）与连接测试。
- 设置面板支持 API Key / Base URL / 模型和“测试连接”；不保存远程服务端密钥，Key 仅在本机 settings。
- 选中文本菜单新增「AI 翻译」，结果进入独立可拖拽悬浮窗，流式追加译文，可复制或加入词库；不写入 PDF 文本层。
- 侧栏问答面板改为流式显示，优先使用选区及相邻段落，未划词时使用当前页文本作为 Prompt；回答保留段落/页码锚点与 AI 标识。
- 检索框新增「AI 查找」：自然语言直接交给 AI 返回论文 JSON，再由 Crossref / Semantic Scholar 逐条二次校验；未校验条目标记且不生成链接。
- 流式、翻译悬浮窗、Markdown/KaTeX 问答、Block 引用与 AI 推荐均用 stub SSE 验证；Mock 输出继续明确标注。

**验证（2026-11-13）**
- 科普样本作者识别修复；内置自检 **56/56**。
- AI 流式 stub：译文分片 `你好 / ，世界`，问答分片 `核心 / 结论是演化。`，侧栏显示流式结果与当前页上下文。
- 后端代理：合法 PDF 200、HTML 403、私网 403、POST 405；前端失败弹窗含复制与打开按钮。

## 最新修复（公式 / PDF 完整性 / 图表型文档）

**1. 公式只认后端结构，Canvas 原图裁剪**
- 删除浏览器降级解析中的符号/等号公式正则；前端只消费后端 JSON 的 `type=formula`。旧缓存中由启发式生成的 formula 块在打开时自动降级为普通文本，不再误裁正常正文。
- FormulaLayer 优先用已渲染 canvas 按 bbox 裁剪像素（`object-fit:contain`），容器改为 `display:block`，取消 flex 居中挤压；仅在裁剪失败且存在 LaTeX 时使用 KaTeX，并按 bbox 宽高比等比缩放。
- 公式层独立于 TextLayer/Overlay，`user-select:none`，不插入文字标签；样本公式实测为 `<img>` 裁剪、object-fit contain，无横向压缩。
- Dorcus / spidroins 旧缓存中的误识别公式块经迁移后 formula 数均为 0。

**2. 检索全文只接受合法 PDF**
- 新增 `core/pdf-validate.js`：严格检查文件头 `%PDF-`，识别 HTML、JSON、空文件与乱码；导入、打开、检索保存三条路径共用。
- 保存检索结果时，按 `检索结果 pdfUrl → Unpaywall（设置中的联系邮箱）→ OpenAlex → Crossref link` 解析开放获取 PDF；直连失败会走已配置的 CORS 代理，但任何响应都必须通过 `%PDF-` 校验。
- HTML 网页、登录页、JSON 错误响应、超 120MB 文件均被拒绝。没有合法 PDF 时**不再生成占位/网页快照 PDF**，只保存元数据；打开时明确提示「该文献没有可用 PDF 全文」，并给出 DOI/原文入口说明。
- 检索页保存按钮不再覆盖内部结果提示；Mock 结果直接保存元数据，不发起真实下载。

**3. 图表型 / 补充材料文档双轨兼容**
- MetadataService 前置分类：首页出现 Supplemental Information / Supplementary Material / Data S1，或图像/图表面积占比 ≥90%，标记 `documentKind=graphics`；标记 bbox 高度 >50% 页高的视觉块为 largeVisual，内部文字不参与目录/图注引用。
- TocService 对图表型文档放弃字号启发式，直接以 Figure S1、Table S2 图注（后端 caption 类型优先，缺失时只对图注式文本做辅助匹配）生成目录；无图注时退回整页图版节点。补充材料优先保留 S 系列，排除正文 “Related to Figure 1” 噪声。
- FigureLinkService 扩展 `Figure S` / `Table S` 目标与正文热区，跳转使用图注/表格 bbox；图表型文档的正文引用扫描由 FigureLinkService 接管，CitationService 不再误生成数字/author-year 热区。
- 跨页图片继续通过 `figureGroup` 在侧显中拼接；Overlay 图片标签增加「跨页 N 部分 / 大图」提示。

**验证（2026-11-13）**
- spidroins 补充材料 PDF：21 页，标题恢复为 “The rise and diversification of spidroins in the deep-time evolution of spiders”；`documentKind=graphics`、supplemental=true；目录从 129 条字号噪声降为 15 条（Figure S1–S14 + Table S2），每个节点 bbox 精确到图注文本；FigureLinkService 目标为 15 个 S/Table 目标。
- 公式：内置示例公式块用 canvas 裁剪图显示，容器 display=block、object-fit=contain、user-select=none；Dorcus/spidroins 的误识别 formula 均为 0。
- PDF 完整性：HTML 字节被 `PdfValidate` 拒绝；假 `*.pdf` 文件导入返回「文件不是合法 PDF（HTML 网页，不是 PDF）」；无 OA PDF 的检索结果只存元数据，打开时显示元数据提示；stub 验证 HTML→CORS 代理→合法 PDF 能通过。
- 检索保存：stub OA 候选经 OpenAlex/Unpaywall/Crossref 收集，HTML 候选被拒后继续尝试下一个；真实 Crossref 检索仍成功。
- 自检 56/56。

## 最新重构（TextFlow 引用 / CORS 降级 / 目录跳转）

**1. 正文引用改为文本流重组**
- 新增 `js/services/text-flow.js`：整页遍历 TextLayer 的 textNode，拼成 `fullText`，同时保存每个字符到 `{node, offset}` 的映射；span 的几何间距用于补空格/换行，跨 span、跨行、`et al.`、`[1–3]` 都能作为一个完整特征被识别。
- 正则只做特征提取：author-year 支持 `(Author et al., 2020)`、`(Author & Author, 2019)`、`(Author and Author, 2018)`、叙述式 `Author (2020)`，年份 1900–2099；数字引用支持 `[1]`、`[1,2]`、`[1-3]`、`[1–3]`，范围展开为独立目标。
- 命中后回到 `fullText` 的原始索引，查回真实 textNode，创建 Range，再用 `getClientRects()` 得到矩形；最终转换为 PDF 坐标，缩放/旋转后按当前 viewport 还原。Overlay 只追加定位 div，TextLayer 节点结构完全不变。
- author-year 仍必须命中参考文献姓氏+年份字典；数字必须命中 refMap。未命中不画假热区。纯空白/页眉页脚/参考文献正文区按物理位置排除。
- PDF 原生 GoTo 目标名（如 `...CR12-DES...`）会提供真实参考文献编号、目标页和 XYZ 坐标；当后端 references 缺失时用于补全 refMap。参考文献页渲染后再用 TextFlow 补全作者/年份并自动重扫正文。

**2. 检索跨域自动降级**
- 直接 `fetch` 失败（CORS/超时/网络）后自动按顺序尝试自定义 CORS 代理、AllOrigins、corsproxy.io；支持 `https://my-proxy.com/?url=`、`{url}`/`{rawUrl}` 占位符。
- 设置面板新增「网络与 API」：跨域策略（自动/仅自定义/关闭）、自定义 CORS 代理 URL、Semantic Scholar API Key（官方申请链接）、通用搜索后端代理。
- 公共代理请求会剥离 `x-api-key` / `Authorization` / `Cookie`；S2 Key 只随直连请求发送，不转发给第三方代理。
- 直连与代理均失败时显示可操作提示：`arXiv 接口请求受限，请检查网络或在设置中配置代理`；Semantic Scholar 同样提示配置 Key/代理。代理成功时检索继续，不展示错误。

**3. 目录跳转不再落在页眉**
- PDF Outline 的 Fit/XYZ 目标经常把 top 指向页顶（top-down y=0），此前闪烁因此落在页眉。现在 `goToRegion` 在目标页渲染完成后用 TextFlow/TextSnap 在页内寻找标题真实 Range，优先排除上下 7% 页边距的重复 running header，再用修正后的 bbox 滚动和闪烁。
- `PDFViewer.waitForPageReady()` 轮询 canvas + TextLayer 就绪；`waitForScrollIdle()` 等待平滑滚动停稳后才读取/绘制。闪烁矩形仍相对 `.page` 容器绝对定位，滚动偏移只在滚动目标计算时读取一次，避免把全局滚动量混入 PDF 坐标。

**验证（2026-11-13）**
- 新样本 Dorcus PDF：14 页；原生 CR 目标 + 参考文献 TextFlow 补全后 refMap 覆盖 1–70（含正文 `[1–6]`、`[7, 19–23]` 等范围展开），页码/坐标来自 PDF 目标；TextFlow 识别 21 个数字引用与 4 个 `et al.`/`and` author-year 引用，全部 Range 校准；复合引用点击弹出 6 个目标；单条引用跳转返回条正常。
- 蛛形纲样本：TOC 为 21 个 Outline 节点；原先多个节点的 bbox 是 y=0，跳转后已修正到正文标题（示例 `1. Introduction` y≈538.8，闪烁 top≈439.9px），不再落在页眉；author-year 标记文本包含完整括号，如 `(Scholtz and Kamenz, 2006)`。
- Crossref 真实请求成功，标题中的 `<i>` 等 HTML 已清洗；CORS stub 验证直连失败自动走 AllOrigins、代理请求无 `x-api-key`；代理全失败时 UI 出现「打开网络设置 / 申请 S2 Key」引导。
- 内置样例自检 57/57（含 TextFlow 偏移映射 / CORS 密钥隔离 / 跳转时序闸门 / PDF 文件头 / 图表型分类 / 公式正则移除 / 作者级联 / AI Markdown/KaTeX / 全文 Prompt / 翻译状态机 / 整篇共享译文 / 划词段落缓存 / 中英词典 / PDF 代理）；Overlay 根与全部引用热区仍为 `pointer-events:none`。

## 本轮引用热区修复（2026-11-13）

问题现象：正文引用旁出现无关热区，点击无反应；复合引用处理不稳定。

诊断结论：

- 真实 PDF 中 89 个 native_link 全部没有 refMap 目标，旧逻辑仍给它们创建热区；这是“死热区”的主因。
- 原生 Link rect 本身并不大（最大约 28×28pt，页面占比 <0.2%），不是 rect 过大的问题。
- 兜底正则文本干净且目标有效，但旧解析把段落合并到 360×600pt（占页面 45.7%）。TextLayer 精确匹配失败时又回退到整个 bbox，导致热区包住旁边的正文。
- 坐标转换正常（往返误差 <0.8px）；问题不在此。
- 修复后真实 PDF：最大兜底标记 bbox 约 470×12pt（1.24% 页面），最大正文块高度 600pt → 214pt。

修复规则：

1. 只有“成功映射到 refMap 且经 TextLayer **精确文本**命中”的标记才生成热区；native_link、未匹配、exact miss 一律不生成交互热区，只在引用调试中显示原因。
2. TextSnap 增加严格模式：禁止 bbox 兜底；span 兜底（仅用于参考锚点）要求完全包含或覆盖率 ≥80%。
3. 复合引用永远弹出目标列表，每行显示“第一作者 · 年份”，点击任一目标跳转；低置信时额外显示核对/忽略提示。
4. 每个文本矩形单独生成热区，不再用跨行 Union 大框；热区零 padding。
5. Overlay 根节点和所有热区均为 `pointer-events:none`；点击由 PDF 阅读区容器上的 `pointerdown/pointerup` 代理处理。移动 >5px 视为划词拖拽，绝不触发链接；≤5px 且无有效选区才做几何命中测试。
6. 新增 `FigureLinkService`：全局 figure/box map；正文 `Fig. 1` / `Figure 2` / `Box 2` 命中后跳到对应图注/版块 bbox 并闪烁。
7. 对照模式改为独立可拖拽悬浮窗（absolute + left/top），不再占用固定阅读区列；图片放大使用独立 `ImageLightbox`（标题栏拖动整窗 transform translate3d、窗口内滚轮缩放、背景遮罩/关闭按钮/Esc，z-index 默认 55 低于侧边栏 60，可在设置中调整）。三栏分割线更新宽度后触发 PDFViewer 容器 resize 处理；适宽模式重新计算 viewport，手动缩放模式保持比例并启用横向滚动。
8. 段落合并结合字号差、栏内行距中位数、首行缩进、句末标点、断词连续性与最大高度，避免把整栏合成一个巨型 Block。

诊断开关：访问 `index.html?debugCitations=1`，或 `localStorage.setItem('pr.debugCitations','1')`，然后在控制台运行 `__papereader.citations.diagnose()`；引用调试弹窗也有“打印诊断日志”。

## 本轮升级（三栏 / 悬浮窗 / 引用命中）

- **引用编号强归一化**：refMap 只用纯数字 key；`[1]`、`1.`、`" 1 "`、全角数字都会清洗为 `"1"`。复合拆分兼容 `[1, 3, 5]`、`[1-3]`、`[1 – 3]`、`[1，3；5]`。
- **空白/符号归一化吸附**：原始精确匹配失败后，会忽略空白、全角、逗号/分号、长短横线差异再做一次精确 Range 匹配；不会退化为整段 bbox 热区。
- **诊断链路**：`?debugCitations=1` + 引用调试「打印诊断日志」或 `__papereader.citations.diagnose()`；输出原始字符串、原始目标 ID、清洗后 ID、缺失目标、refMap 键值、被拒绝生成热区的原因。真实 PDF 复跑得 69 条合法 `[x]`，其中 20 条带空格范围，14 条走归一化吸附。
- **三栏分割线**：`#splitLeft/#splitRight`，pointerdown/move/up 动态修改 CSS 变量 `--left-w/--right-w`，双击重置，键盘 ←/→ 调整，宽度存 localStorage。中心容器宽度变化触发 PDFViewer ResizeObserver；适宽模式自动 refit，手动缩放模式保留比例。
- **可拖拽悬浮窗**：`DraggableWidget` 用于译文对照；图片使用独立 `ImageLightbox` 悬浮窗，按住标题栏拖动整窗，图片本身不拖动，滚轮缩放图片；关闭按钮/遮罩/Esc 均可用。
- **横向滚动**：PDF 放大后 `#readerWrap` 出现横向滚动条；`#readerSplit/#pdfViewer` 使用 max-content 宽度，Overlay 与 canvas 同属 `.page`，滚动天然同步。

## 本轮升级（目录 / 词库 / 选区 / 公式）

- **目录聚合与树形 UI**：TocService 根据字号、数字编号、标题类型筛选并合并碎片；同页按阅读顺序排序，生成可折叠层级树。TocPanel 支持层级缩进、折叠、点击平滑定位与黄色区域淡出闪烁；滚动时 ScrollSpy 高亮当前章节。
- **词库深度联动**：保存词条时一并保存 PDF 坐标；Overlay 新增 `.vocab-layer`，用可配置颜色的虚线标注原文。词库列表改为手风琴：默认只显示词语/翻译单行，展开后看上下文、论文标题/作者与跳转按钮；跳转触发蓝色区域闪烁。
- **动态选区阈值**：mergeRects 使用 `fontSize×0.6` 的 X 间隙和基于中心点偏差的 Y 判定；X 紧贴的上下标强制合并。SelectionService 仅使用 Range.getClientRects() 精确到 offset，不使用 span 整体 boundingRect；指针移动 <3px 忽略选区；超过半页的单个矩形按中线拆分并记录诊断。
- **独立公式层**：`formula-layer` 位于 Canvas 之上、交互 Overlay 之下；现在优先从已渲染 canvas 按 bbox 裁剪原图像素，裁剪失败才用本地 KaTeX 并按 bbox 等比缩放。公式对应 TextLayer span 被移除/隐藏；容器 `user-select:none`，每个公式有独立「复制公式」按钮。
- **验证**：内置示例自检 41/41；目录按物理字号/结构阈值输出 4 个根节点 / 6 项（示例，含 2 个 h2 子级）；公式层 KaTeX 渲染且公式文字不在普通 TextLayer；词库虚线、手风琴、跳转闪烁已 DOM 测试；动态合并/上下标/3px 点击忽略/巨宽矩形拆分已单测。

## 本轮升级（科普杂志目录 / 参考文献外链 / 全局手风琴 / 可拖拽图片窗）

- **引用补全**：真实 PDF 的左右栏参考文献常被浏览器降级解析压成同一行。CitationService 现在从 references 与 reference blocks 构建字典；数字引用仍走 refMap，author-year 引用只在“候选姓氏+年份”命中字典后生成热区，正文不再补跑全量 `[x]` 正则。
- **Figure / Box**：FigureLinkService 不再只认 `caption/box` 类型，而是从文本头 `Figure N.` / `Box N.` 建目标，兼容被误分类成 h2/p 的标题、`Figs.`/`Figures` 复数与 `Fig. 2a` 字母后缀；真实 PDF 已识别 Figure 1/2 与 Box 1/2。
- **科普杂志目录（上一轮方案，现已被结构优先方案取代）**：曾用文本/字号混合过滤恢复杂志目录；本轮改为 PDF Outline + heading 类型 + 正文字号众数 + bbox/长度/强调，文本正则不再参与目录语义猜测。
- **目录兜底**：Heading 类型缺失或过滤后少于 2 项时，按每页字号 Top3 + 非通栏宽度回退聚类；左侧目录新增「＋ 添加选中」，把 PDF 选区设为手动目录节点，支持编辑/删除并写入 `doc.tocManual`（IndexedDB 持久化）。
- **参考文献外链**：新增 `ReferenceLinkService`，只消费 `type=ref/reference` 的 Block，正则提取 DOI/URL（含 doi.org 跨行断裂修复，拒绝页码残片），再用 `TextSnap` 的 DOM `Range.getClientRects()` 吸附到 TextLayer 精确位置。`.ref-link-hot` 是 Overlay 中唯一显式 `pointer-events:auto` 的热区；点击/Enter 用 `window.open(..., 'noopener,noreferrer')` 打开。Grossnickle 实测 5 个完整 DOI 外链、全部 Range 吸附成功，残缺 URL 不生成错误链接。
- **全局手风琴**：新增 `ui/accordion.js`，浮动栏、Glossary、图片侧显、词库、批注、书签和左侧词库列表均包裹为 `[data-acc-block]`，共用 `max-height` 过渡与 aria 状态；只改变侧栏 scrollHeight，不改变三栏宽度或触发 PDFViewer 重建。
- **可拖拽图片窗**：`ImageLightbox` 从全屏 Modal 改为非模态悬浮窗：无全屏遮罩（layer `pointer-events:none`，panel `auto`）；标题栏 pointerdown/move/up 拖动整窗 `transform: translate3d`；图片容器 `overflow:auto`，滚轮缩放后显示横纵滚动条；✕/Esc 关闭；z-index 默认 55（Canvas/Overlay 之上、侧栏 60 之下），设置中可改为 1–200。
- **PDFViewer**：`goToRegion` 在横向缩放场景同时计算 `scrollLeft`，右栏引用/图注跳转后不会被横向裁切；保留页面懒渲染与 TextLayer 完成后定位。

## 本轮升级（非模态图片窗 / 页面快照 / 双轨检索）

- **非模态图片窗**：移除 `.ilb-backdrop` 全屏遮罩和外部点击关闭；图片浮窗打开时仍可操作底层 PDF（Overlay 根仍 none，只有 panel 为 auto）。图片容器的 `max-width/height` 改为按容器尺寸测量后用内联宽高缩放，`overflow:auto` 产生真实滚动条，缩放使用滚轮/按钮，窗口位置用 title bar 的 `translate3d` 移动。
- **页面快照**：工具栏新增「视口快照」与「框选截图」。`SnapshotService.captureViewport()` 只截取当前阅读视口与页面容器的交集；`startSelection()` 在 `readerWrap` 上创建独立半透明 `.snap-mask`，拖拽画虚线框，距离上下左右边缘 50px 时用 14px/16ms 自动滚动，按 `scrollLeft/Top` 映射文档坐标，支持跨页长截图。截图后以 base64 展示在浮动窗，提供「下载 PNG」「保存到侧边栏」；保存项 `bbox:null、isSnapshot:true`，不会生成 Overlay 图片热区。
- **双轨检索**：新增 `SearchService`：DOI 自动路由 Crossref（并以 Semantic Scholar 兜底）；关键词默认同时查询 arXiv / Crossref / Semantic Scholar，通用轨可经设置中的后端代理接 Google CSE 或 SerpAPI；URL 直接生成链接卡片；arXiv/Crossref/S2/通用结果统一归一化为 Paper；5 分钟内存缓存、S2 1.1s 节流、配额/代理失败自动降级学术轨，完全断网时仅显示明确标注的 Mock 示例；左栏「检索」页提供来源下拉、仅 PDF、路由提示、来源图标和卡片点击打开官网。
- **Overlay 红线**：只新增 ReferenceLinkService 的 `.ref-link-hot` 为显式 `pointer-events:auto`；引用/图片/图表/词库热区仍为 none；快照 mask 和图片浮窗都不放进 Overlay，不改变根节点 `pointer-events:none`。

## 本轮重构（结构优先 / PDF Outline / author-year / 检索接口）

- **目录改为结构优先**：打开 PDF 后先 `getOutline()`，解析命名目标/页码/顶部坐标，直接生成 1–6 级目录；无 Outline 才使用后端 `type=heading`，再退到物理启发式。物理启发式只读字号众数、bbox、长度 ≤100、bold/color/fontName 强调和 caption block 的 y 区域，不再用期刊词/编号等文本正则猜语义。
- **作者与标题**：首页标题用“避开期刊运行头的位置（y≥8%）+ 最大字号 + 足够宽度 + 相邻行合并”确定；作者优先 `author/authors` Block，否则取标题正下方、字号位于正文与标题之间、水平与标题重叠的最大字号簇；Abstract/DOI 只作辅助锚点。Abstract 区域中的 “Article history” 因字号低于正文被物理排除。
- **author-year 引用**：references 的 firstAuthor/surname/year 或 reference block 的“姓氏 + 4 位年份”行建立字典（蛛形纲样本 109 个目标）。正文只做极宽泛括号/et al/&/and + 年份候选拆分，必须命中字典才生成 TextLayer 热区；未命中的普通文本不会画假热区。跨行/跨页 Range 不完整时，选中文本后点侧栏「查引用」走字典反查。
- **不再直接扫 DOM/innerText**：删除 `DocumentModel.fallbackRegexMarkers` 及 parse-service 的全量 `[x]` 扫描；正文特征提取统一在 `TextFlow` 重组后的 fullText 上完成，正则只是特征提取器，合法性仍由 refMap/字典校验。
- **检索接口配置**：设置增加 Semantic Scholar API Key 与官方申请链接、后端搜索代理地址；S2 请求带 `x-api-key`。Crossref 查询固定 `rows=10&filter=type:journal-article`，结果字段清洗为标题/作者/年份/DOI 链接；网络/CORS 失败时检索页显示“打开设置 / 申请 Key”引导，卡片刻意不展示摘要等噪声。
- **验证**：内置示例自检 41/41（4 个根 / 6 项，h2 子级正确）；蛛形纲 PDF 14 页读取 PDF Outline 21 个节点（1 级根 + 2–4 级子节），标题与 4 位作者正确；author-year 字典 109 项、26 个 marker 全部 TextLayer 吸附（27 个矩形热区），点击「Shultz, 2007」跳转并把返回条显示为 `已跳转到参考文献 · Shultz, 2007`；选区「查引用」同样命中字典。检索 stub 验证 Crossref URL 含 `rows=10&filter=type:journal-article`、Crossref 卡片只有标题/作者/年份/DOI、S2 请求带 `x-api-key`、网络失败出现配置引导。Overlay 仍为根 `pointer-events:none`，引用热区由 Page 代理点击。

## 数据与 Mock 声明

- 设置、批注、书签、词库、论文十问、API Key（仅本机）存 `localStorage`；PDF、图片、结构化文档存 `IndexedDB`（`papereader-modular`）。
- **AI 默认 Mock**；检索默认调用真实结构化 API，失败才显示明确标注的 Mock 示例。翻译/问答/整篇翻译均显示「AI 生成，请核对原文」；示例论文、Mock 检索结果、参考文献、图片为占位，不构成真实论文内容。
- 真实 AI：设置中填 OpenAI 兼容 Base URL / Key，前端直连会受 CORS 限制，建议后端代理。真实检索同理；抓取网页正文须遵守版权。
- 真实 PDF 解析：建议**本地部署 Docling/MinerU + GROBID**，PDF 文件不上传第三方；未配置时使用浏览器解析。开发者可通过 `?debug=1` 查看置信度与校准细节。

## 已知限制（诚实说明）

- 纯前端规则不可能可靠解析任意复杂 PDF；浏览器降级只做文本行/栏/参考编号的粗略聚类。科普杂志的全宽图片若无后端 image bbox，图片侧显不会凭空生成；可使用工具栏「页面快照」或部署 Docling/MinerU。
- 目录优先 PDF Outline / 后端 `heading`；浏览器降级把多行标题合并进正文块时，物理启发式无法凭空拆回，可能少项，请用「＋ 添加选中」手动目录节点校正。
- 数字引用在 TextFlow 重组后按页提取，并由 refMap 编号校验；普通正文不会被当成引用。author-year 依赖参考文献姓氏+年份质量，无法命中时使用选区「查引用」。
- 公共 CORS 代理可能被网络环境屏蔽，且会看到目标 URL；失败时请配置自有代理。Unpaywall 需要设置联系邮箱；未配置时仍会尝试 OpenAlex 与 Crossref link。Semantic Scholar 有免费限流，超限自动跳过；所有真实接口因 CORS/网络/配额失败且无结果时才显示明确标注的 Mock 示例。
- 检索结果保存时只有通过 `%PDF-` 校验的开放获取 PDF 才会写入全文；外部 PDF 固定经本机 `server.js` 的 `/api/proxy-download` 下载，找不到合法全文时只保存元数据并弹出复制原始链接的提示，不抓取网页源码伪造全文。
- AI 接口必须支持 OpenAI 兼容 `chat/completions` 与流式 SSE；浏览器直连第三方 AI 服务可能受 CORS 限制，可把 Base URL 指向自己的代理。未配置、超时或失败时回退 Mock，并明确标注非真实 AI 输出。
- AI 对话式文献查找返回的任何条目都必须经 Crossref / Semantic Scholar 二次校验；未通过条目不生成链接、不可打开、不可保存。AI 仍可能编造文献，校验是使用前提。
- 「词典查询」使用 ECDICT 学术词库 + AI 轻量词条；未收录且 AI 不可用时只显示明确提示，不伪造释义。语境解释请用「AI 语境翻译」。
- 快照合成读取已渲染 Canvas；跨屏长截图会自动触发页面懒渲染，单张输出限制在 12000px 以内，避免浏览器 Canvas 内存溢出。
- 扫描版 PDF、表格内部文字、跨页阅读顺序、复杂浮动元素可能需要 Docling/MinerU；图表型文档的目录/跳转依赖图注 bbox，后端图注越完整越稳定。
- GROBID 坐标不是最终热区；必须经 TextLayer 吸附，校准失败会显式降级。
- 公式只认后端 `type=formula`；前端不再用符号正则猜公式。优先 canvas 裁剪原图像素，裁剪失败才用本地 KaTeX 等比兜底；公式文本不进入普通 TextLayer。
- 识别调试的自动结构检查针对内置示例；非示例 PDF 的复合引用/重复文献等结构可能不存在。

## 验收自检

页面右上「📋」→「运行验收自检」。内置示例会自动渲染全部页面并检查：

- 视觉层 canvas / TextLayer span / Overlay `pointer-events`
- 原生 Link 注释是否被禁用
- mergeRects 合并/碎片过滤、PDF 坐标往返
- 复合引用目标数、refMap、重复参考文献
- TextLayer 吸附、人工修正入口
- 元数据未取正文第一段
- 双栏、Highlights、跨页 Glossary、Box、跨页 Figure + 后页图注、公式、期刊页眉
- AI Mock 标注、批注/书签服务、聚焦/调试入口

当前实现自检通过 **57/57**（内置示例）。翻译统一为 `off / side-by-side / translation-only` 三态：并排对照为原文/整篇译文双栏、各自独立滚动并卸载 PDF canvas；仅译文把整篇结构化文本直接交给 AI，Markdown 回答贴入主视图。两种视图共享单一 `__document__` 缓存，图注/表注不翻译，表格/图片/公式只保留版面占位；长选区优先复用整篇译文的段落缓存，未命中再调用 AI 语境翻译。整篇翻译 2 路并发、保留内部 Block 锚点、失败可重试，退出视图后可在后台完成。中英词典使用 ECDICT 学术子集约 65k 词头 + 词形回退 + 学术优选释义 + AI 轻量兜底；图片快照层级 10015，浮于侧栏和顶栏之上。《环球科学》样本作者字段恢复为「撰文 迪特哈德·陶茨（Diethard Tautz） 翻译 樊亦非 审校 顾红雅」；外部 PDF 下载改由 `server.js` 的 `/api/proxy-download` 完成（浏览器 UA、302、`%PDF-`/403 校验），失败弹窗可复制原文链接；AI 已接入 Markdown/KaTeX 问答、全文 Block RAG、`[Block_N]` 原文定位、AI 对话式文献查找（真实 API 二次校验）、可拖拽语境翻译，以及“中英词典查询 / AI 语境翻译”双模式选词。Dorcus 样本：14 页；原生 GoTo 目标 + 参考文献 TextFlow 补全后 refMap 覆盖 1–70，`[1–6]`、`[7, 19–23]` 等复合引用可展开到全部编号；21 个数字引用与 4 个 author-year 全部由 TextLayer Range 校准。蛛形纲样本：14 页、PDF Outline 21 个节点，Outline 的 y=0 目标跳转后由 TextFlow 修正到正文标题位置，不再落在页眉。spidroins 补充材料：21 页，识别为 graphics/supplemental，标题恢复为 “The rise and diversification of spidroins in the deep-time evolution of spiders”，目录为 15 条 Figure S1–S14 + Table S2，前端误识别公式为 0。检索层实测 Crossref 成功并清洗 HTML 标题，CORS 代理 stub 验证自动降级与 API Key 剥离；HTML 假 PDF 在导入/打开/保存三处均被 `%PDF-` 校验拒绝，无 OA 全文时只保存元数据。Overlay 根仍 `pointer-events:none`；引用/图片/图表/词库热区无变化，仅参考文献 DOI/URL 的 `.ref-link-hot` 显式为 `auto`。受 in-app 浏览器后台节流影响，滚动与过渡动画不推进，但渲染时序、Range 坐标、目录/图注 bbox、文件完整性和网络请求参数均已通过脚本验证。

## 许可与素材

- 代码为演示原型；示例文字、图表与参考文献均为虚构占位。
- `vendor/pdfjs/` 为 Mozilla pdf.js（Apache License 2.0）最小化分发，仅用于本地渲染。
- 真实论文 PDF 不随项目分发；请自行导入。
