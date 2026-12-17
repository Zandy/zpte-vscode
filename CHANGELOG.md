## 0.7.1 — 2026-12-17

- 默认关联新增 `.zpte.htm` 后缀：`contributes.languages` 的 `extensions` 调整为 `[".zpte", ".zpte.htm"]`；新增示例与模板推荐 `.zpte.htm`（浏览器可直接预览，同时自动识别为专属 `zpte` 文件类型），`.zpte` 纯 IDE 场景继续默认支持，普通 `.htm` 不自动接管、仍可通过 `files.associations` 手动关联；`check-structure` 补充后缀断言，README 中英双语同步后缀约定。

## 0.7.0 — 2026-12-16

- 内置 server 升级至 zpte-language-server 0.7.0：诊断入口优先 `Zpte::validateDetailed()`（旧引擎回退 `Zandy_Template::validateDetailed()`）；数据校验补齐 `aliasOf` 与自带 `attributes` 冲突检查，摘要区分引擎显式指令与隐含闭合标签
- 对齐引擎与 LSP 最新语言面：内置 server 重新导出（props、组件属性/cache/defer、embed 与 component 同权、闭合条目）；TextMate 语法补 `props` / `for-else` / `break` / `continue` 与裸 `defer` 属性（严格边界，不误染 `$row.defer` / `data-defer`）；`macro` / `block-parent` 片段修正为 `name="…"` 合法形态，新增 `props`、组件 cache、组件 defer 片段；README 修正 CSP/enableScripts、片段数、安装版本示例、`comment-literal` legend，并注明预览为非流式 `outString()`，`defer`/event 不等于 `Zpte::stream()`
- 渲染预览加载引擎内置插件（按引擎目录存在性加载 `plugins/builtin.php` 与 `plugins/component-defer.php`）：component/props/cache 生效；非流式下 `append` 由 shutdown 追加、`script` 默认禁用、`event` 明确 halt；预览冒烟补充真实组件/props/cache/defer 断言
- 渲染预览新增改名引擎防护：仅当 `enginePath` 与引擎目录下 `Template.php` 真实路径一致时才加载同级 `plugins/builtin.php` 与 `plugins/component-defer.php`，避免改名引擎重复加载预览插件；无 `plugins/` 目录的独立 `Template.php` 仍按原逻辑跳过插件加载
- TextMate 指令名匹配的 lookaround 边界已修正，纯 TextMate 消费方也能看到指令名着色（不依赖 LSP 语义 token）

## 0.6.1 — 2026-12-11

- 内置 server 同步 LSP 0.6.1（ICU `offset:N` 补全与正则适配）
- snippets / 内置 server 语言数据：循环元数据变量名对齐 `$_zpte_loop`（引擎 v1.20.1 移除旧名）

## 0.6.0（2026-12-05）

- 渲染预览增强（扩展自身）：
  - 诊断覆盖层：预览页顶部列出当前文档全部诊断（LSP 结构诊断），
    点击条目跳回编辑器对应位置（光标落位 + reveal）；
  - 输入防抖热刷新：未保存的编辑内容经临时文件参与渲染（不触碰磁盘
    原文件），停顿 800ms（可配 `zpte.preview.liveReloadDelay`）即刷新；
    `zpte.preview.liveReload` 可整体关闭；保存仍即时刷新；
  - Webview 切换为 nonce CSP（`script-src 'nonce-…'`）+ postMessage
    增量更新（保留滚动位置）；诊断数据经不可执行 JSON 通道传递；
- server 工件升级 zpte-language-server 0.5.0：新增 `textDocument/references`
  （block 名继承链内 / 宏名全局 / include 路径引用查找）；
  codeAction quickfix 扩展（with 缺 "=" 补齐、交错嵌套相邻闭合交换）；
  新增模板格式化（保守块结构缩进）；
  修复路径参数偏移差一与符号链接路径口径（macOS /var → /private/var）。
- server 同步新增：documentLink 惰性 resolve（大 tplDir）、semanticTokens
  `declaration` 修饰符（块/宏定义名）+ `range` 行区间子集、references
  `includeDeclaration=false`、pull 诊断（textDocument/diagnostic 双轨）、
  completion `name="` 值上下文补全（block 继承链祖先块名 / macro-call
  tplDir 宏名）。

## 0.5.3（2026-12-05）

- server 工件升级 zpte-language-server 0.4.0：新增 8 个 LSP 能力——
  documentLink（include/extends 路径可点击）、documentHighlight（块指令同族
  高亮）、codeAction quickfix（未闭合块补闭合 / 多余闭合删除）、formatting
  （保守块结构缩进）、rename（block 继承链 / 宏全局）、workspace/symbol、
  signatureHelp（过滤器 / 指令签名）、inlayHint（include 自动补 .htm 提示）；
  semanticTokens 图例新增 `keyword`（`as`/`with` 关键字）。
- 扩展自身零改动，全部为 server 侧能力。

## 0.5.2（2026-12-04）

- 语义着色：zpte-language-server 0.3.1 的 semanticTokens 图例新增标准
  `keyword`；`loop`/`foreach`/`custom-loop` 的 `as`、`template` 的 `with`
  在开启语义着色时与 TextMate 一致（Zed/Neovim 等 LSP 客户端同受益）。
- server/ 工件重新导出（0.3.1）。

## 0.5.1（2026-12-04）

- TextMate 语法：指令关键字补 `as` / `with`（`loop ... as ...`、
  `template ... with {...}`）——与 JetBrains 语法同源对齐；
  grammar 冒烟 6/6 通过。
- 无行为/API 变化，纯语法着色修正。

## 0.5.0（2026-12-01）

**业界标准架构迁移：扩展改为 LSP client，语义能力单后端化。**

- **架构**：诊断/补全/悬停/定义/大纲/折叠/语义着色全部由独立后端
  zpte-language-server（PHP，stdIO JSON-RPC 2.0）供给；扩展通过官方
  `vscode-languageclient` 包（dependencies，v12.0.0）消费——
  `LanguageClient`（documentSelector: zpte + html，输出通道「ZPTE
  Language Server」），server 进程 `php <server>/bin/zpte-lsp`（复用
  `zpte.phpPath`）。扩展内七份内联语义实现删除
  （providers/completion|hover|definition|document-symbols|folding-ranges|
  diagnostics|semantic-tokens.js 及其共享底座 common.js/scanner.js），
  双实现漂移风险归零。`engines.vscode` 按依赖要求上调至 `^1.91.0`
  （**破坏性**：不再支持更老的 VSCode）
- **server 分发**：随扩展打包（业界标准）——新增 `npm run build-server`
  （scripts/build-server.mjs）从 zpte-language-server 仓库复制
  bin/ + src/ + data/ 到 `server/`（含 BUILD-INFO.txt 溯源），
  .vscodeignore 不再忽略 node_modules（运行时依赖随包）；新配置
  `zpte.serverPath`（默认空 = 内置工件，非空 = 外部 server，开发调试）。
  php 不可用 / 工件缺失 → 中文错误提示（附「打开设置」），不中断渲染预览
- **共享契约**：initializationOptions =
  `{ zpte: { tplDir, enginePath, delimiters: {logicLeft, logicRight,
  varLeft, varRight} } }`（全部沿用既有 zpte.* 配置组装；server 0.2.0 起
  贯通 delimiters，0.1.x 忽略未知键）。`zpte.*` 配置变更 → 重启 server
  （initializationOptions 在 initialize 时一次性下发）
- **semanticTokens**：扩展零代码消费——vscode-languageclient 默认声明
  dynamicRegistration，server 0.2.0 就绪后（legend
  directive/directiveClose/output/filter/string/commentLiteral）动态注册
  自动生效，与 TextMate 叠加（LSP 标准 augmentsSyntaxTokens）；package.json
  的 semanticTokenTypes/semanticTokenScopes 贡献删除（legend 归属 server）
- **数据单一来源移交**：扩展内嵌 data/zpte.json 与 scripts/check-data.mjs
  删除（语言数据与漂移检测随语义后端移交 server 仓库；扩展残留副本即漂移）
- **自留（VSCode 特有，不经 LSP）**：渲染预览（zpte.preview + Webview，
  providers/preview.js）、TextMate grammar（高亮兜底）、片段、
  language-configuration
- **验证**：新增 scripts/smoke-lsp.mjs 永久冒烟——真实 JSON-RPC 打包工件
  端到端（initialize 契约/能力断言、push 诊断、补全/悬停/定义/大纲/折叠、
  -32601 协议边界、shutdown→exit 退出码 0）；smoke-e46.mjs 精简为 E6 预览
  专用（E4 断言由 LSP 冒烟覆盖）；check-structure.mjs 重写为 0.5.0 断言
  （server 工件完整、装配代码存在、双实现残留为零、engines 一致性）

**破坏性变化**：语义能力（诊断/补全/悬停/定义/大纲/折叠/语义着色）由
server 供给，诊断时机/补全内容/悬停文档等行为与 zpte-language-server
版本绑定（server 升级即全 IDE 生效）；VSCode 最低版本升至 1.91；
`data/zpte.json` 与 `check-data` 工作流自扩展移除。

## 0.4.0（2026-12-01）

T3 工具链 L3 层：定义跳转 / 渲染预览。

- **定义跳转（E4）**：新增 DefinitionProvider（providers/definition.js）——
  `<!--{template child.htm}-->` / `<!--{extends base.htm}-->`（含
  `'base.htm'`、`"base.htm"` 引号形态）路径跳到 tplDir 下对应模板文件
  （outCache 语义：相对 tplDir 根解析、无 `.htm`/`.html` 扩展名自动补
  `.htm`、支持子目录）；`<!--{include helper.php}-->` / `<!--{include_once
  helper.php}-->` 按 `tplDir . 路径` 直拼语义跳转（不补扩展名）；`<!--{call
  name="x"}-->` 宏名跳到同文档 `<!--{macro name="x"}-->` 定义处（引擎宏
  注册表按模板文件独立，故仅同文档匹配）。目标不存在、含 `$` 的动态路径、
  literal 字面块内均静默不跳转。基准目录 `zpte.tplDir`（新增配置），留空
  回退工作区根目录 → 文档目录。定界符感知（复用 providers/scanner.js，
  自定义定界符组合同样可用）
- **渲染预览（E6）**：新增命令 `zpte.preview`（编辑器标题按钮 + 命令面板，
  providers/preview.js）——当前文档先保存，spawn php 子进程以引擎实例 API
  `new Zandy_Template_Engine(array('tplDir' => zpte.tplDir, 'cacheDir' =>
  系统临时目录))->outString($name, $vars)` 渲染，stdout 捕获后经 Webview
  展示；模板名为文档相对 `zpte.tplDir` 的相对路径，变量来自新配置
  `zpte.previewVars`（JSON 对象字符串，默认 `"{}"`）。Webview 沙箱：
  `enableScripts: false` + `localResourceRoots: []` + CSP `script-src
  'none'`（只展示渲染结果，模板内联样式可用）。容错不弹系统错误：引擎
  halt（退出码 255）/ php 进程失败 / 超时（10s）/ `zpte.previewVars` 非法
  JSON / 文档不在 tplDir 内均在 Webview 内错误面板展示；tplDir / enginePath
  未配置时信息提示（附「打开设置」动作）。保存当前预览文档自动刷新，
  预览文档关闭即收回面板
- **配置**：新增 `zpte.tplDir`（模板根目录，定义跳转与渲染预览共用）、
  `zpte.previewVars`（预览注入变量 JSON）
- **验证**：新增 `scripts/smoke-e46.mjs` 永久冒烟（vscode 桩
  scripts/vscode-stub.cjs + 真实引擎 php 进程端到端：E4 路径/宏跳转断言、
  E6 渲染输出与错误分支断言）；`scripts/check-structure.mjs` 升级覆盖
  0.4.0 贡献点（8 配置键、definition provider 注册、zpte.preview 命令与
  editor/title + commandPalette 菜单、Webview 沙箱安全项）

## 0.3.0（2026-12-01）

T3 工具链 L3 层：诊断集成 / 定界符感知 / 文档大纲 / 代码折叠。

- **结构诊断（E1）**：打开/保存 `.zpte` 与 `.html` 文档时 spawn
  `php -r 'require <enginePath>; …'` 调引擎 `Zandy_Template::validateDetailed()`，
  产出带错误码（ZTE100–ZTE107）/行号/修复建议的诊断（source: `zpte`）；
  php 进程失败、超时（5 秒）或输出非 JSON 时静默跳过并在输出通道 `zpte`
  记一条日志；文档关闭即清除诊断；同文档重复触发自动终止进行中的进程。
  新增配置 `zpte.phpPath`（默认 `php`）与 `zpte.enginePath`（默认空 = 禁用）
- **定界符感知（E2）**：新增配置 `zpte.delimiters.logicLeft/logicRight/varLeft/varRight`
  （默认与引擎常量一致）。自定义组合时动态注册 SemanticTokensProvider，
  按配置扫描逻辑标签/输出/过滤器/字符串/模板注释着色，消歧规则对齐引擎
  （分离/同位/包含三种形态）；默认组合时自动注销（TextMate 兜底，减开销）。
  图例 6 类：directive / directiveClose / output / filter / string /
  comment-literal，与 `contributes.semanticTokenTypes` 严格一致并经
  `semanticTokenScopes` 映射 TextMate scope 回退取色
- **文档大纲（E3）**：DocumentSymbolProvider 按 block 配对（if/loop/foreach/
  for/switch/php/literal/autoescape/block/custom-loop/when/macro/cache，以
  data/zpte.json 的 block 清单为准）产出层级符号；elseif/else/case/default/
  loop-else 等标记挂为子节点；SymbolKind 按语义选择（条件 Boolean、循环
  Array、switch Enum、宏 Function、literal String 等）；顶层根符号为模板名；
  仅作用于 zpte 语言文档
- **代码折叠（E5）**：FoldingRangeProvider 产出块起止行折叠区间（含 literal
  保护区）与跨行模板注释折叠；起止同行的块不折叠
- **共享底座**：`providers/scanner.js` 定界符配置解析与文档扫描（大纲/折叠/
  语义着色共用）；`scripts/check-structure.mjs` 静态自检（configuration 6 键、
  语义 token 图例与 provider 一致、providers 注册齐全、node --check 全绿）；
  `data/zpte.json` 仍为唯一数据源（本次无增补，check-data 通过）
- **架构**：单文件 `extension.js` 拆分为入口 + `providers/` 八模块
  （CommonJS、零第三方依赖）
- **漂移检测修复**：`scripts/check-data.mjs` 补充从引擎 `matchLeadingExtends()`
  提取 `extends` 指令的规则（引擎 F-02 重构后该匹配从插件源码移入引擎共享
  实现，来源仍归 template-inheritance 插件），恢复指令 51 项全对齐

## 0.2.0（2026-12-01）

T3 工具链 L2 层：补全与悬停文档。

- **指令补全**：`<!--{` 之后补全全部 51 个指令名（含 `/if`、`/loop` 等闭合标签），
  块级指令带参数占位（`if` → `if $cond`），内置与插件指令一并收录
- **过滤器补全**：`{$var|` 之后补全 22 个内置过滤器 + 10 个按需插件过滤器；
  带参数者插入 `name:` 与参数占位
- **is 测试补全**：`is ` 之后补全 11 种类型（empty/null/array/object/int/string/bool/
  float/numeric/callable/scalar），并提示 `is not` 否定写法
- **悬停文档**：悬停指令名、`|过滤器`、is 类型与 `is` 关键字时展示 Markdown
  文档（中英双语说明 + 语法 + 参数 + 示例 + 来源）
- **数据单一来源**：`data/zpte.json` 收录指令 / 过滤器 / is 类型，补全项 label 与数据一致
- **漂移检测**：`scripts/check-data.mjs` 从引擎仓库提取 `testTypeNames()`、
  `registerDirective` 内置保留清单、`plugins/*.php` 的 `registerFunction` /
  `registerDirective` 注册名，与数据逐项对比，缺项或来源标注错误即非零退出

## 0.1.0（2026-12-01）

首个版本（T3 MVP：L0 语法高亮 + L1 编辑辅助）：

- TextMate grammar：指令注释 / 花括号输出 / 模板注释分色，
  CSS `{prop:value}` lookahead 守卫
- is 测试 9 类型高亮（empty/null/array/object/int/string/bool/float/numeric）
- 16 个结构片段（zpte- 前缀）：if/loop/foreach/for/switch/trans/literal/
  autoescape/template(with)/extends/cache/comment
- language-configuration：注释切换 / 括号匹配 / 自动闭合
- 语言 id `zpte`（默认关联 .zpte；.htm 经 files.associations 按需关联）
