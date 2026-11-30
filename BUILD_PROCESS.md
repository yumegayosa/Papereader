# Papereader：从零构建到 1.0.1

> 版本：**1.0.1**（2026-11-30）
>
> 说明：项目此前是在同一工作区内连续迭代，README 记录了多个功能批次，但没有历史 Git tag。本文按“依赖关系”和 README 中的版本描述，把构建过程整理为 M0–M10 回溯里程碑。里程碑编号用于叙述，不代表当时发布过独立版本；1.0.0 是首个正式提交版本，1.0.1 是词典与站点更新版本。
>
> 依据：仓库内 README 的功能/验证记录、当前 52 个 JavaScript 模块、9 个 CSS 文件、内置示例与真实 PDF 回归结果。没有把未实现的功能写入本文。

---

## 关键问题速览：四个真正改变项目方向的时刻

> 如果只想看这份文档的一节，先看这里。下面四个问题不是功能清单，而是项目几次“看起来已经能用，实际一测就出问题”的转折。它们分别改变了引用、解析、翻译和本地文件同步的做法。后面的 M0–M10 是完整构建记录，这一节是重点复盘。

### 1. 引用热点：从“画出坐标”到“证明文字真的存在”

**表面问题**

真实 PDF 里，正文引用旁边经常出现奇怪的点击区：有时点下去没反应，有时热区大得包住旁边一整段正文，有时复合引用只能跳到第一个目标。

**一开始的错误直觉**

第一反应是坐标换算错了。但坐标往返测试误差小于 0.8px，说明问题不在换算。继续排查后看到两个更根本的原因：

- PDF 自带的原生链接没有参考文献目标，旧逻辑却仍然给它们生成了点击区；
- 当文字层精确匹配失败时，旧逻辑退回整个段落 bbox，结果引用框变成 360×600pt，覆盖了页面近一半。

**真正的转折**

不再把“解析器给出的 bbox”当成真相，而是把 TextLayer 里的真实文字当成唯一真相：

- 先找到页面上真实存在的文字 Range；
- 找不到，就不画交互热点；
- 复合引用整体作为一个入口，点开列出全部目标；
- 原生链接、未匹配、精确命中失败，一律只保留说明，不生成假热点；
- 最后保留人工修正入口，允许用户自己指定目标或划选正确位置。

**结果**

最大可疑热区从 360×600pt 降到约 470×12pt；真实 PDF 中 69 条合法 `[x]` 引用可以正常处理，其中 20 条带空格范围、14 条需要归一化后吸附。Grossnickle 样本的 5 个完整 DOI 外链全部吸附成功，残缺 URL 不生成链接。

**留下的判断**

> 宁可少一个热点，也不能多一个假热点。

---

### 2. 真实双栏论文：从“相信解析”到“承认前端边界”

**表面问题**

内置示例很规整，真实论文一导入就暴露出大量碎片：左右栏文本交错、页眉页脚混进正文、参考文献被当成正文、表格单元格进入翻译。

用 Dorcus 论文测试时，浏览器解析产生 324 个正文块，其中 218 个不足 60 字符；部分左右栏被合并成一个 483pt 宽的长块，句子互相穿插。

**当时的三个选择**

1. 继续加正则和规则，把复杂版面“猜”得更准；
2. 在前端重写一套复杂版面引擎；
3. 承认前端能力有限，把责任分开。

选择第三条并不是放弃，而是重新划分边界：

- 解析层优先消费 Docling/MinerU/GROBID 的结构化结果；
- 浏览器解析只做可运行兜底，允许人工修正；
- 翻译层不再“有什么块就翻什么”，而是先清理输入：跳过图注、表注、参考文献、补充材料；表格只保留位置；过滤被长段落覆盖的短碎片；
- 页眉、页脚、页码在解析层明确排除；
- 参考文献标题选择“最后一个后续存在编号条目的 References”，避免被表格列头骗到。

**结果**

同一篇论文的翻译输入从约 61k 字符降到约 39.7k，正文段落从 324 个降到 79 个，chunks 从 3 个降到 2 个；表格变成 4 个明确占位，参考文献和致谢不再进入 Prompt。

**留下的判断**

> 与其把更多错误内容塞给模型，不如先把不该翻译的东西拿掉。

---

### 3. 翻译：从“逐段卡片”到“一篇共享译文”

**表面问题**

最初的翻译很直观：每个段落生成一张译文卡片，并排模式右边一列卡片。但真实使用后问题越来越明显：

- 段落太碎，译文也碎；
- 并排和仅译文各自维护一套状态；
- 图注、表格、参考文献产生大量无用内容；
- 切换阅读模式时容易重复请求；
- 长句划词仍然要重新调用一次 AI，费用和等待都浪费。

**真正的转折**

重新问了一个问题：用户是在读“36 个段落卡片”，还是在读“一篇论文”？

答案是后者。于是把翻译收敛为一套共享的整篇译文：

- `doc.translations.__document__` 成为唯一缓存；
- 并排和仅译文读取同一份译文；
- 切换模式不中断请求；
- 图注、表注不翻译，表格/图片/公式只保留占位；
- 翻译在后台完成后持久化，退出再进入仍能看到；
- 整篇翻译保留内部 Block 锚点，但显示时剥离；
- 长选区优先复用整篇译文的段落缓存，命中时不新增 AI 请求。

这里也做过取舍：没有把“逐块精确对齐”继续做深，因为那会把系统重新推回卡片模型；改用“整篇译文 + 内部锚点”的折中，既保留可定位能力，又让阅读体验连贯。

**结果**

同一篇论文最终得到 2 个 chunks、2 路并发、85 个段落 segment；长选区命中缓存时 `explainTermInContext` 调用数为 0；整篇译文在并排和仅译文之间共享，切换不重复请求。

**留下的判断**

> 翻译的状态应该只有一份；视图只是同一份译文的两种呈现。

---

### 4. 本地文件夹：从“导入文件”到承担双向责任

**表面问题**

“导入本地文件夹”听起来只是多一个按钮，但真正做到双向同步后，问题变成了：

- 本地新增、修改、删除，网页要不要跟着变？
- 网页新增、移入、删除、移出，本地文件要不要跟着变？
- 浏览器重启后，文件夹权限还在吗？
- 删除时如果本地文件删不掉，网页记录要不要删？
- 本地删除了文件，网页上的批注怎么办？

**当时的错误直觉**

最容易做的是一键读取文件，导入完就结束。但这不是同步，只是一次性拷贝，用户之后每次改动都会产生两份不一致的数据。

**真正的转折**

把“同步”当成一个需要承担后果的产品承诺，而不是文件复制：

- 用浏览器目录授权保存文件夹句柄；
- 句柄存 IndexedDB，刷新后还能恢复；
- 每 8 秒检查一次，窗口重新获得焦点时也检查；
- 网页侧的导入、粘贴、保存 OA PDF、移动、删除都触发对应本地操作；
- 本地重命名在大小/时间匹配时保留原文献记录和批注；
- 首次连接前明确提示：删除是双向的，网页删除会删本地文件；
- 权限过期后显示「需授权」，由用户重新点击同步；
- 先只同步第一层 PDF/TXT/Markdown，不递归子目录，避免在 1.0.0 就引入复杂的目录树映射。

**结果**

沙箱目录实测：2 个文件初始导入，新增后变 3 个；修改本地文件后网页内容和本地大小/时间同步；删除本地文件后网页条目移除；网页新建文献写入本地 `Web note.txt`，网页删除后本地文件移除；目录句柄刷新页面后仍可读取。删除/移出同步文件夹也有明确提示。

**留下的判断**

> 同步不是“把文件读进来”，而是对两边的增删改负责；做不到的部分要提前说清楚。

---

### 这四个问题共同说明了什么

- **先找真相，再画界面**：引用和选区最终都以真实文字为准，不以解析器的近似坐标为准。
- **少即是多**：翻译质量提升的关键，很多时候是删掉不该送进去的内容。
- **状态要集中**：翻译只有一份缓存，视图只是呈现方式。
- **边界要可见**：浏览器解析、AI、文件夹权限都有做不到的地方，必须让用户看见，而不是假装成功。

这四点比“做了多少功能”更能代表这个项目的开发过程。

---

## 1. 起点：先定不可妥协的约束

Papereader 的目标不是把 PDF 重新排成网页，而是做一个“仍像在读原论文”的阅读器：

- 视觉层始终是 pdf.js 渲染的原 PDF 页面；
- 选择、引用、批注、词库、图片全部叠加在原文之上；
- 不修改 PDF 文本层，不向 TextLayer 插入业务标签；
- 所有解析结果必须落到稳定 Block ID 和 PDF 坐标；
- Mock、占位论文、占位图片、占位译文必须明确标注；
- API Key 只存本地，不硬编码，不做 CORS/版权绕过；
- 图片窗必须非模态，可拖拽，不遮挡阅读。

这些约束直接决定了后续技术选择：

1. **不用前端框架重写页面**：项目采用 `index.html + classic script`，用 `window.PR` 命名空间装配服务，双击静态服务器即可运行。这样 pdf.js、TextLayer、Overlay 的生命周期完全可控，也避免构建器和框架 DOM 与 PDF 页面互相干扰。
2. **不自己实现文本层**：使用 pdf.js 官方 TextLayer，所有 Range、选区、引用吸附都基于真实 DOM span。
3. **Overlay 根永远 `pointer-events:none`**：只有具体热区或明确允许交互的 `.ref-link-hot` 使用 `auto`，点击由页面级 `pointerdown/pointerup` 代理判断，避免阻断划词。
4. **浏览器降级解析只是“可运行兜底”**：真正的复杂版面解析优先 Docling/MinerU + GROBID；浏览器解析必须把低置信、人工修正入口说清楚。
5. **没有真实数据就明确说没有**：不生成假 PDF、假论文、假 DOI、假参考文献。

最终形成的三层结构：

```text
canvas       原始 PDF 视觉层（annotationMode:0）
TextLayer    透明 span，原位选择/复制/搜索
Overlay      坐标交互层，根 pointer-events:none
```

坐标约定：

- 解析坐标：页内点坐标、top-down，`{x,y,w,h}` + 页面宽高；
- 选区持久化：PDF bottom-up 矩形数组；
- 缩放/旋转时用 viewport 重新计算，不对 Overlay 做 CSS 缩放。

---

## 2. M0：工程骨架与可运行样本

**要解决的问题**：先证明“原版式页面 + 可交互叠加层”这条路线可行，而不是先堆功能。

完成内容：

- `server.js`：零依赖静态服务器，解决 pdf.js Worker 在 `file://` 下的同源问题；
- `index.html` + `css/base.css / layout.css / reader.css`：三栏骨架、顶栏、阅读区、浮层容器；
- `js/core/runtime.js`：`PR` 命名空间、事件总线、全局状态、通用工具；
- `js/core/storage.js`：localStorage 小数据 + IndexedDB `papereader-modular` 内容库；
- `js/sample/sample-layout.js` 与 `sample-pdf.js`：生成 5 页复杂版面示例，覆盖双栏、浮动 Highlights、跨页 Glossary、Box 1/2、跨页 Figure、复合引用、重复参考文献；
- `js/app.js`：服务与 UI 的装配中心；
- `js/boot.js`：启动入口。

第一批自检约 41 项，重点验证：

- canvas / TextLayer / Overlay 是否同时存在；
- `annotationMode:0` 是否禁用了 pdf.js 原生 Link；
- 坐标往返、`mergeRects` 合并碎片；
- 示例 PDF 的双栏、Box、跨页图注、公式、期刊页眉是否可被结构化描述。

**关键决定**：示例不是“装饰”，而是回归基线。后续每次改动都尽量在内置示例上运行自检，避免真实 PDF 的差异掩盖基础回归。

---

## 3. M1：引用热区、坐标吸附与人工修正

**遇到的问题**：真实 PDF 的引用旁出现无关热区；native Link 没有 refMap 目标却仍生成点击区；复合引用 `[1–6]` 不展开；TextLayer 碎片导致引用命中不稳定。

诊断出的根因：

- pdf.js 原生 Link 注释没有 refMap 目标，不能作为引用热区；
- 旧逻辑在 TextLayer 精确匹配失败时退回整段 bbox，热区会包住旁边正文；
- 段落合并过宽，引用 bbox 可能达到页面近一半面积；
- 引用的中括号、空格、全角字符、跨 span 文本需要统一归一化。

实现路径：

1. `js/core/coord.js`：PDF 坐标 ↔ viewport 往返；
2. `js/services/text-snap.js`：按文本或近似 bbox 找真实 span，严格模式禁止 bbox 兜底；
3. `js/services/text-flow.js`：把整页 TextLayer 重组成 `fullText`，保存字符到 `{textNode, offset}` 的映射；
4. `js/services/citation-service.js`：
   - refMap 只用纯数字 key；
   - 复合引用整体一个热区，点击列出全部目标；
   - 数字引用必须命中 refMap；
   - author-year 必须命中姓氏 + 年份字典；
   - native_link、未匹配、精确命中失败一律不生成热区；
5. `js/services/overlay-manager.js`：只追加定位 div，不向 TextLayer 插入标签；
6. `js/ui/citation-popover.js`：复合目标列表、未匹配提示、修正入口；
7. `js/ui/debug-view.js`：开发者模式下的块视图/引用视图、来源与吸附方式；
8. `js/services/reference-link-service.js`：参考文献 DOI/URL 使用 TextLayer Range 吸附，`.ref-link-hot` 是唯一显式 `pointer-events:auto` 的热区。

关键规则：

- 热区不跨行取 Union 大框，每个文本矩形单独生成；
- 指针移动 >5px 视为划词拖拽，绝不触发链接；≤5px 且无有效选区才做几何命中；
- 原生 Link 只在开发者模式保留坐标，不参与用户点击。

回归：

- Grossnickle 14 页 PDF：5 个完整 DOI URL 被识别，残缺 URL 被拒绝；
- 真实引用样本：69 条合法 `[x]`，20 条带空格范围、14 条走归一化吸附；
- 复合引用 `[1–6]`、`[7, 19–23]` 可展开全部目标；
- 重复参考文献用遮罩折叠，PDF 原文不变。

---

## 4. M2：目录、词库、选区、公式

这一阶段解决“读者真正会用到的第二层功能”。

### 4.1 目录

- 首选 PDF `getOutline()`，解析命名目标、页码和顶部坐标；
- 无 Outline 才使用后端 `type=heading`；
- 最后才用字号、位置、长度、加粗/颜色等物理启发式；
- 目录 GoTo 目标经常把 y 指向页顶，`goToRegion` 在页面渲染后用 TextFlow/TextSnap 找真实标题位置，避开 running header；
- 目录支持折叠、ScrollSpy、手动“＋ 添加选中”。

验证样本：

- 蛛形纲 PDF：14 页、PDF Outline 21 个节点；原先多个节点的 y=0 目标被修正到正文标题；
- 内置示例：目录 4 个根 / 6 项，含 h2 子级。

### 4.2 词库与选区

- 保存词条时同时保存 PDF 坐标；
- Overlay 增加独立 `.vocab-layer` 虚线标注，不参与点击和划词；
- 词库侧栏改为手风琴，默认只显示词语/翻译单行，展开后显示上下文、论文、跳转；
- `mergeRects` 使用字号×0.6 的 X 间隙和中心点偏差合并碎片，上下标强制合并；
- 选区只用 `Range.getClientRects()`，不用 span 整体 bbox；
- 超过半页的单个矩形按中线拆分并记录诊断。

### 4.3 公式

这里做过一次重要纠偏：

- 删除浏览器降级解析中的符号/等号公式正则；
- 前端只消费后端结构化 `type=formula`；
- FormulaLayer 优先从已渲染 canvas 按 bbox 裁剪原图像素，`object-fit:contain`；
- 只有裁剪失败且存在 LaTeX 时才使用本地 KaTeX；
- 公式层独立于 TextLayer/Overlay，`user-select:none`。

回归中，Dorcus / spidroins 旧缓存里的启发式公式块迁移后 `formula = 0`，避免误裁正文。

---

## 5. M3：图片窗、页面快照与阅读布局

**问题**：图片查看、译文对照和侧栏互相挤占空间；全屏 Modal 会打断阅读；PDF 放大后横向内容被裁切。

完成内容：

- `js/services/image-service.js`：按 bbox 裁剪原始渲染图；跨页图用 `figureGroup` 合并；
- `js/ui/image-lightbox.js`：
  - 非模态悬浮窗，无全屏遮罩；
  - 标题栏拖动整窗，图片区域滚轮缩放；
  - 图片容器真实 `overflow:auto`；
  - 关闭按钮 / Esc；
  - z-index 默认 10015，高于顶栏和侧栏；
- `js/services/snapshot-service.js`：
  - 视口快照只截取阅读区与页面的交集；
  - 框选截图有独立 mask，拖到边缘自动滚动；
  - 跨页长截图按 `scrollLeft/Top` 映射文档坐标；
  - 结果以 base64 展示，可下载 PNG、保存到侧边栏；
  - 快照项 `bbox:null, isSnapshot:true`，不会生成 Overlay 图片热区；
- `js/ui/splitters.js`：三栏分割线、键盘调整、双击重置；
- PDF 放大后阅读区出现横向滚动条，Overlay 与 canvas 同属页面容器，滚动天然同步；
- 后来进一步加入图片 90° 旋转、角度显示和“窗口可移出屏幕”。

这个阶段确立了之后所有悬浮 UI 的共同原则：**非模态、可拖拽、不改变原文布局、不进入 Overlay 根。**

---

## 6. M4：双轨检索、跨域代理与 PDF 完整性

**问题**：学术检索和出版社 PDF 都受 CORS 限制；很多“PDF URL”实际返回 HTML 验证页；不能为失败结果伪造 PDF。

检索层：

- `js/services/search-service.js`：
  - DOI 自动路由 Crossref，Semantic Scholar 兜底；
  - 关键词同时查询 arXiv / Crossref / Semantic Scholar；
  - URL 直接生成链接卡片；
  - 通用轨可经后端代理接 Google CSE / SerpAPI；
  - 结果统一归一化为 Paper，5 分钟内存缓存；
  - S2 1.1s 节流、配额/代理失败降级学术轨；
  - 断网时只显示明确标注的 Mock 示例；
- 设置增加 Semantic Scholar API Key、CORS 策略、自定义 CORS 代理、通用搜索后端代理；
- 公共代理请求剥离 `x-api-key / Authorization / Cookie`，Key 只随直连请求发送。

外部 PDF：

- `server.js` 新增 `/api/proxy-download`：
  - 只允许公网 HTTP/HTTPS，拒绝私网/凭据 URL；
  - 浏览器 User-Agent、自动跟随 302、限制 80MB；
  - 响应必须通过 `%PDF-` 文件头校验，HTML/验证页返回 403 JSON；
- 前端 `fetchPdf` 固定走可配置的下载代理，并在前端再校验一次 `%PDF-`；
- Unpaywall（邮箱）/ OpenAlex / Crossref link 用于寻找 OA 全文；
- 失败时只保存元数据，弹窗允许复制原始链接或浏览器打开，不生成假 PDF。

`core/pdf-validate.js` 把 `%PDF-` 校验复用到导入、打开、检索保存三条路径。

验证：

- arXiv PDF 经代理返回约 2.2MB `%PDF-`；
- example.com HTML 被 403；
- 私网 SSRF 被 403；
- 非 GET 返回 405；
- HTML 假 `*.pdf` 导入被拒绝。

---

## 7. M5：结构优先解析、作者级联与补充材料

这一阶段把“从 PDF 里猜”改成“优先消费结构化结果”。

解析层：

- `js/services/parse-service.js`：两段式管线：
  1. 配置 Docling/MinerU 时调用本地版面服务；
  2. 未配置时使用浏览器降级；
  3. GROBID 可补参考文献与正文引用；
- 后端坐标在 ingest 时归一化为页内 top-down；
- 浏览器降级解析负责粗粒度行/栏/字号聚类，并明确标注为实验性结果。

作者与元数据：

- 后端 `author(s)` 最优先；
- 首页角色前缀（撰文 / By / Author(s): / 翻译 / Translated by）；
- 标题下方字号窗口；
- 最后才是通用文本兜底，并排除摘要、DOI、邮箱、机构、数字噪声；
- 《环球科学》样本作者恢复为“撰文 迪特哈德·陶茨（Diethard Tautz）翻译 樊亦非 审校 顾红雅”。

图表型/补充材料：

- 首页出现 Supplemental Information / Supplementary Material / Data S1，或图像面积 ≥90%，标记 `documentKind=graphics`；
- 目录改用 Figure S1–S14 / Table S2 图注，不再使用正文字号噪声；
- 正文 `Figure S` / `Table S` 由 FigureLinkService 接管；
- spidroins 21 页补充材料目录从 129 条噪声降为 15 条，前端误识别公式为 0。

这一阶段的结论：**前端不负责复杂版面理解，只负责消费结构化 Block、校准坐标和呈现。**

---

## 8. M6：AI 服务层与 AI 阅读功能

**问题**：AI 不能只是“接一个聊天框”，它必须能读全文、能引用原文、能在断网/无 Key 时明确降级。

`js/services/ai-service.js` 作为统一 AI 基础层：

- OpenAI 兼容 `/chat/completions`；
- SSE 流式解析、30 秒空闲 abort、失败回退 Mock；
- 只从本地设置读取 Base URL / Key / Model；Key 不硬编码；
- 支持普通翻译、语境翻译、整篇翻译、全文问答、AI 文献推荐、连接测试；
- `marked` + `DOMPurify` + KaTeX 渲染 Markdown/公式；
- `[Block_N]` 引用转可点击按钮，由 `CitationService.jumpToAiReference()` 映射回 PDF 坐标。

AI 问答：

- 全文 Prompt 按 Block 顺序拼接，控制在约 10k tokens；
- 当前页、选区、问题进入 user message；
- 回答要求引用 `[Block_N]`，不存在的 Block 不编造；
- QA 面板流式显示，点击引用回跳原文。

AI 文献查找：

- AI 只返回纯 JSON 论文列表；
- 每条再用真实 Crossref / Semantic Scholar 校验；
- 校验失败的条目标记“AI 提供，未校验”，不生成链接、不可保存；
- 只保留真实 API 返回的标题、作者、DOI/URL。

划词翻译：

- 独立可拖拽悬浮窗；
- 选区上下文取 Block 文本前后各 50 字符；
- 流式追加、Markdown 渲染、可复制/加入词库；
- 关闭窗口会 abort 请求，避免继续消耗 token。

---

## 9. M7：翻译三态与整篇共享译文

翻译功能经历过大改，最终收敛为 `off / side-by-side / translation-only` 三态。

### 9.1 唯一数据层

`js/services/translation-service.js` 只保留一个文档级缓存：

```text
doc.translations.__document__ = {
  translated, status, mock, error, segments, sourceRevision
}
```

并排与仅译文读取同一个 `__document__`，切换模式不重新请求；翻译完成同时可用。

### 9.2 输入清理

- 源文来自结构化 Block；
- 图注、表注不翻译；
- 图片、表格、公式只保留 `[此处有插图]`、`[此处有表格]`、`[此处有公式]`；
- 页眉、页脚、页码、参考文献、补充材料、致谢、作者信息跳过；
- 版权/通讯信息、被长段落 bbox 覆盖的短碎片过滤；
- 标题保留 Markdown 层级；侧边栏/脚注保留标签。

### 9.3 请求与缓存

- 长文按约 6000 tokens 切块；
- 2 路并发；失败可重试；
- Prompt 保留内部 `[Block_<id>]` 锚点，显示前剥离；
- 完成时写 `segments[blockId]`；
- `DOCUMENT_SOURCE_REVISION` 变化会让旧缓存自动失效重译；
- 切到“仅原文”不再 abort，翻译在后台完成并持久化。

### 9.4 划词复用

- 长选区先按 `selection.anchor.paragraphId` 查整篇段缓存；
- 命中则直接显示段落译文，标注“整篇译文缓存 · 未新增 AI 请求”；
- 短词/短句、低覆盖率、旧缓存无 segments、AI 丢失锚点时回退 AI 语境翻译；
- 不会为划词自动启动整篇翻译。

### 9.5 词典

- ECDICT 离线学术子集约 65,000 词头（MIT）；
- ECDICT 词形映射 + 学术优选释义；
- FreeDict 只在 ECDICT 文件不可用时作为备用；
- AI 轻量 JSON 兜底，总超时约 3 秒；
- `evolution` 实测返回音标与“演化”。

---

## 10. M8：真实 PDF 碎片与 AI 性能修复

用 Dorcus 真实论文测试时，原解析产生：

- 324 个正文块，其中 218 个不足 60 字符；
- 左右双栏被合并成 483pt 宽的通栏块，文本交错；
- 页眉/页码未正确排除；
- 表格列头 “References” 抢先命中，真正参考文献未排除；
- Table 3/4 单元格进入翻译 Prompt；
- 旧翻译源约 61k 字符、3 个 chunks，串行请求。

逐层修复：

1. 浏览器解析在页面中线附近按列切分，双栏不再交错；
2. 页眉/页脚阈值提高到 45px，识别 `Page X of Y`；
3. 参考文献标题选择“最后一个后续存在编号条目的 References”；
4. 翻译输入增加表格状态机：`Table N` 后跳过表格行，只输出 `[此处有表格]`；
5. 跳过参考文献、补充材料、致谢、作者信息、Funding；
6. 过滤被长段落 bbox 覆盖的短碎片；
7. 整篇翻译改为 2 路并发；
8. 切到“仅原文”不 abort，后台完成。

修复后的同一 PDF：

- 左右栏分离，42 个页眉识别；
- 翻译源 79 段、约 39.7k 字符、2 个 chunks；
- 4 个表格占位；
- 参考文献/后置材料不进入 Prompt；
- 2 路并发实测 `maxActive = 2`；
- 85 个段落 segment 可用于划词缓存。

同时修复了真实 bug：更新已有文献时，`existing` 与保存的 papers 不是同一份对象，导致本地文件内容更新而本地大小/时间字段未保存；改为直接更新同一份记录。

---

## 11. M9：页面修缮、开发者模式与图片旋转

目标从“能跑”转向“默认界面只保留用户功能”。

- 调试入口默认隐藏：`?debug=1` 或 `localStorage.setItem('pr.debugUI','1')` 才显示原始块、识别视图、引用调试、架构自检、解析质量摘要与 conf/bbox；
- 工具栏移除/隐藏 `原始块 / 调试 / 引用调试 / 架构说明`；
- 基本信息面板移除“解析质量摘要”、平均置信度、低置信块、内部来源字符串；
- 文献库隐藏元数据空间标签；
- `layoutBadge` 只显示“浏览器解析 / 本地解析 / 内置示例”；
- “重复文献”仅在存在重复项时显示；
- “引用关系调试”默认改为“修正引用”：普通用户只看到标记、目标编号、页码、状态、定位/划选/忽略；
- Hero、图片侧显、旋转 Toast、目录 Toast、浏览器解析提示去掉实现术语；
- 图片窗加入 90° 旋转、角度显示、复位；
- 图片窗拖动不再以屏幕为边界，可移出视口；双击标题栏回中央。

默认页面中文界面扫描已无可视“调试 / 推断 / 置信 / 原始块 / 引用调试 / 解析质量”等字样。

---

## 12. M10：本地文件夹双向同步

**问题**：用户不想只能在网页里“新建文件夹”，希望直接接管一个本地论文目录，并保持双向一致。

实现：

- 左侧文献库增加“导入本地文件夹”；
- 使用 File System Access API `showDirectoryPicker({mode:'readwrite'})`；
- 目录句柄写入 IndexedDB `sync` store（数据库升级到 v2）；
- 每个同步文件夹记录 `local: { rootName, linkedAt, lastSyncAt, status }`；
- 文献记录增加 `localFileName / localFolderId / localKind / localExt / localFileSize / localFileLastModified`；
- 本地 → 网页：新增/修改导入或更新；删除移除网页条目；
- 网页 → 本地：上传、粘贴、OA PDF 保存、移入时写入；删除、移出时删除本地文件；
- 8 秒轮询 + 窗口聚焦/可见时检查；文件夹状态显示“本地 / 同步中 / 需授权 / 同步失败”；
- 首次连接前明确提示双向删除行为；
- 同名重命名在大小/时间匹配时保留原记录；
- 只同步第一层 PDF / TXT / Markdown；
- 权限过期后点击“同步文件夹”重新授权；
- 批注、书签、翻译、阅读进度只保存在网页。

验证（浏览器沙箱目录）：

- 初始 2 个文本文件；
- 新增后 3 个；
- 修改本地文件后网页内容和本地大小/时间同步；
- 删除本地文件后网页条目移除；
- 网页新建写入 `Web note.txt`，网页删除后本地文件移除；
- 本地 PDF 可导入并记录大小/类型；
- 目录句柄刷新页面后仍可读取；
- UI 导入按钮 → 确认 → 自动导入 → 状态显示完整通过。

---

## 12.5 1.0.1 增量：更可靠的静态词典与站点发布

1.0.1 不再优先使用旧的 FreeDict 释义，而是引入 ECDICT 学术子集：

- 约 65,000 个词头，优先保留考试标签、词频较高的词和论文常见学术词；
- 约 33,000 条词形映射，支持 `results`、`analyses`、`taxa` 等常见变形；
- 对 `table`、`figure`、`reference`、`caption`、`significance`、`trait` 等容易先显示日常义项的单词，增加“学术优先释义”；
- FreeDict 只在 ECDICT 文件不可用时作为备用；
- 词典首次加载约 0.4 秒（本地）/约 1 秒（线上），查词结果裁剪为最多 3 组释义，避免堆砌。

同时完成了 Qoder Sites 静态站点发布、可调设计变量接入和公开访问。默认 AI 代理代码已保留在源码中，但 `HOSTED_AI_PROXY` 默认关闭，不影响访客自行配置 AI Key。

验证：词典查询命中 `phylogenetic / mitochondrial / datasets / table / results` 等学术词；本地和线上自检均为 **57/57**。

## 13. 1.0.0 发布内容

- `package.json`：`name = papereader`，`version = 1.0.0`，`npm start = node server.js`；
- 页面 `<meta name="application-version" content="1.0.0">`；
- `PR.VERSION = '1.0.0'`；
- `server.js` 启动日志输出版本；
- HTML 资源缓存参数统一为 `?v=1.0.0`；
- README 更新到 1.0.0 并同步最终功能；
- 内置自检 **57/57**；
- 默认界面无调试类文案；
- 本次 Git 提交包含全部源码、样式、示例、Vendor、构建说明。

---

## 14. 构建后的架构

```text
index.html
  └─ PR namespace（core/runtime.js）
      ├─ core
      │   ├─ storage.js          localStorage + IndexedDB（contents / sync）
      │   ├─ coord.js            PDF ↔ viewport 坐标
      │   ├─ document-model.js   Block 规范化/阅读顺序/引用
      │   ├─ pdf-text.js         文本行/栏/段落合并
      │   └─ pdf-validate.js     %PDF- 校验
      ├─ services
      │   ├─ pdf-viewer.js       Canvas / TextLayer / 页面懒渲染
      │   ├─ text-flow.js        整页文本流与字符映射
      │   ├─ text-snap.js        TextLayer Range 吸附
      │   ├─ citation-service.js 引用字典/复合引用/跳转
      │   ├─ overlay-manager.js  坐标热区/高亮/词库标记
      │   ├─ parse-service.js    Docling/MinerU/GROBID + 浏览器降级
      │   ├─ search-service.js   arXiv/Crossref/S2/通用轨
      │   ├─ ai-service.js       OpenAI 兼容流式 AI
      │   ├─ translation-service.js 整篇译文唯一数据层
      │   ├─ dictionary-service.js  离线词典
      │   ├─ folder-sync-service.js 本地文件夹双向同步
      │   └─ snapshot/image/figure/reference/formula/toc...
      ├─ ui
      │   ├─ library/search/toc/vocab/info/notes/qa/questions
      │   ├─ selection/citation popover
      │   ├─ translation view / AI widget
      │   ├─ image lightbox / draggable widget / snapshots
      │   └─ debug view（仅 ?debug=1）
      └─ sample
          ├─ sample-layout.js    5 页复杂版面
          └─ sample-pdf.js       由结构化数据生成示例 PDF
```

数据流：

```text
PDF bytes
  → parse service / browser fallback
  → structured blocks + bbox + stable ids
  → DocumentModel normalization
  → PDFViewer canvas + TextLayer
  → Overlay / citation / figure / image hotspots
  → selection / notes / vocabulary / translation / QA
```

翻译流：

```text
blocks + caption/table filters
  → __document__ prompt (Block anchors)
  → 2-way concurrent AI requests
  → translated Markdown + segments
  → side-by-side / translation-only
  → long-selection cache lookup
```

本地文件夹流：

```text
File System Access handle
  → IndexedDB sync store
  → scan every 8s / focus
  → local ⇄ web add/update/delete
  → folder status + toasts
```

---

## 15. 验证方法

项目没有把“截图看起来正常”当成验收标准，主要使用：

- 内置示例自检（最终 57/57）；
- 真实 PDF 回归：
  - Grossnickle 14 页、5 个 DOI；
  - Dorcus 14 页、refMap 1–70；
  - 蛛形纲 14 页、Outline 21 节点；
  - spidroins 21 页、Figure S1–S14 + Table S2；
  - 环球科学 8 页、作者角色前缀；
- 坐标断言：TextLayer Range、PDF 往返、bbox 面积；
- Overlay 断言：根 `pointer-events:none`，只有明确热区 `auto`；
- AI stub SSE：流式文本、Markdown/KaTeX、`[Block_N]`、整篇翻译、划词缓存；
- 后端代理：合法 PDF 200、HTML/私网 403、非 GET 405；
- 本地文件夹：OPFS 沙箱真实目录句柄、双向增删改、刷新后句柄恢复；
- 页面 DOM/state 断言优先，因为 in-app 浏览器后台表面可能为 0×0，平滑滚动和 CSS 过渡不推进。

---

## 16. 从零运行

```bash
cd Papereader
npm start
# 打开 http://127.0.0.1:4173/
```

首次打开：

1. 点击“打开复杂版面示例”验证三层架构；
2. 上传真实 PDF，未配置解析服务时使用浏览器解析；
3. 在设置中配置 AI Base URL / Key / 模型后，测试连接；
4. 左侧“导入本地文件夹”需要 Chrome / Edge；
5. 开发者需要诊断能力时访问 `?debug=1` 或设置 `localStorage.pr.debugUI = '1'`。

---

## 17. 关键取舍与已知边界

- **为什么不做网页重排**：会破坏论文版式、图表位置和读者空间记忆；因此只叠加交互。
- **为什么引用不直接画 bbox**：引擎 bbox 只是大致位置，必须吸附到 TextLayer 真实文本。
- **为什么整篇翻译共享缓存**：避免并排/仅译文重复请求；模式切换不中断翻译。
- **为什么图注/表格不再翻译**：这类碎片对阅读价值低，且会产生大量短段落和幻觉风险；保留版面占位更可信。
- **为什么浏览器解析需要人工修正**：纯前端无法可靠理解任意复杂版面，必须暴露不确定性，而不是假装正确。
- **为什么本地文件夹只同步第一层**：递归目录需要目录树映射、权限和冲突处理；1.0.0 先保证单层可靠。
- **为什么页面必须打开才同步**：File System Access 没有后台文件监听；8 秒轮询是打开页面时的折中。
- **为什么删除是双向的**：本地删除移除网页记录，网页删除/移出删除本地文件；首次连接前明确提示，避免“看似同步、实际留下孤儿文件”。

已知限制：

- 浏览器降级解析对复杂双栏/表格仍是启发式；
- 没有合法 OA PDF 的检索结果只保存元数据，不生成假文件；
- AI 接口的 CORS、配额、模型能力由用户环境决定；
- 本地文件夹需要 Chrome/Edge，权限在浏览器重启后可能要求重新授权；
- 示例论文、参考文献、图片是占位，不构成真实学术内容。

---

## 18. 1.0.0 提交清单

- [x] 版本号统一为 1.0.0（package/meta/PR.VERSION/README）
- [x] 全部源码、样式、示例、Vendor、server.js、构建文档进入 Git
- [x] 默认界面无调试类文案
- [x] 57/57 自检通过
- [x] 翻译共享缓存、图注/表格过滤、划词复用
- [x] 真实 PDF 解析修复与 2 路并发
- [x] 图片旋转与非屏幕边界窗口
- [x] 本地文件夹双向同步
- [x] 保留原版式、Overlay 根 `pointer-events:none` 红线

这份文档不是“事后包装”，而是把项目里真实出现的问题、修复路径和验证证据按依赖顺序串起来。它同时说明了哪些地方仍是启发式、哪些行为会删除文件、哪些能力依赖外部服务——这些边界和功能本身一样重要。