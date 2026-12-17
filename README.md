English | [中文](#zpte-templates-for-vscode中文版)

# ZPTE Templates for VSCode

Editor support for the ZPTE (Zandy_Template) template engine with a **LSP-first architecture**:
semantic capabilities are supplied by a single backend,
[zpte-language-server](https://github.com/Zandy/zpte-language-server)
(diagnostics / completion / hover / definition / outline / folding / semantic highlighting),
while this extension is a standard LSP client + VSCode-specific capabilities
(render preview / TextMate fallback highlighting / snippets).

## Architecture

```
                    ┌────────────────────────────────────┐
                    │ zpte-language-server (PHP)         │  ← sole backend of semantic capabilities
                    │ bin/zpte-lsp (stdIO JSON-RPC)      │    separate repo, independent evolution
                    │ diagnostics · completion · hover · │
                    │ definition · outline · folding ·   │
                    │ semanticTokens (0.2.0+)            │
                    └─────────────────┬──────────────────┘
                                      │ LSP 3.17
     ┌────────────────────────────────┼────────────────────────────┐
     │                                │                            │
┌────┴───────────────────┐ ┌──────────┴───────┐ ┌───────────────────┴──────┐
│ VSCode (this extension)│ │ Zed / Neovim /   │ │ JetBrains etc.           │
│ vscode-languageclient  │ │ generic LSP      │ │ LSP consumers            │
│ + render preview       │ │ client (launched │ │ (LSP Support plugin)     │
│   (Webview)            │ │ via config)      │ │                          │
│ + TextMate fallback    │ │                  │ │                          │
└────────────────────────┘ └──────────────────┘ └──────────────────────────┘
```

| Consumer | Semantic capabilities | Integration |
|---|---|---|
| **VSCode (this extension)** | LSP (server bundled with the extension) | official `vscode-languageclient` package |
| Zed | LSP | `languages` config pointing at `bin/zpte-lsp` |
| Neovim | LSP | `nvim-lspconfig`/`vim.lsp.start` launching `php bin/zpte-lsp` |
| JetBrains (PhpStorm etc.) | LSP (native since 2023.2) or TextMate | LSP Support plugin / TextMate Bundles importing `syntaxes/zpte.tmLanguage.json` (highlighting only) |
| Sublime Text | highlighting only | put `syntaxes/zpte.tmLanguage.json` into Packages |

The concrete shape of the server's semantic capabilities (diagnostic error codes, completion
items, hover documentation, definition-jump rules, semanticTokens legend) is defined by the
[zpte-language-server repository](https://github.com/Zandy/zpte-language-server) —
**the extension no longer embeds any language data or semantic implementations**
(removed as of 0.5.0; any remnant means drift).

## Features

- **Semantic capabilities (LSP, supplied by the server)**: structural diagnostics
  (ZPTE1xx: ZPTE100–ZPTE107 / ZPTE110, pushed on open/change), completion for directives/filters/is tests/
  component attributes/props types, bilingual (Chinese/English) hover documentation,
  definition jumps for include/extends/template paths and component/embed `name="…"` paths,
  block-paired outline and folding, semanticTokens (dynamically registered
  by server 0.2.0+, legend `directive/directiveClose/output/filter/string/
  comment-literal`, layered on top of TextMate)
- **Render preview (E6, VSCode-specific)**: command `zpte.preview` (editor title button +
  command palette) — renders the current document (saved content, or debounced unsaved
  content via a temporary file) by spawning php to call the engine's **non-streaming**
  `outString()` and shows the result in a sandboxed Webview (`enableScripts: true` with a
  per-render nonce CSP `script-src 'nonce-…'` for the bootstrap script only, plus
  `localResourceRoots: []`); when the engine directory contains `plugins/builtin.php` /
  `plugins/component-defer.php`, the preview loads them so component/slot/embed/props,
  component cache and defer semantics are evaluated; template dir `zpte.tplDir`,
  injected variables `zpte.previewVars`; render failures are shown in an error panel
  inside the Webview; saving the currently previewed document (or editing with live
  reload) refreshes automatically. Non-streaming defer behavior: bare `defer` /
  `defer="append"` keeps a `<!--zpte-defer:dN-->` placeholder in the body and appends
  the rendered slow component after the main output at PHP **shutdown**; `defer="script"`
  is disabled by default (`tpl_defer_allow_script` is not enabled), so no backfill script
  is emitted (fallback content is kept and a `<!--zpte-defer-disabled:dN-->` marker is
  appended); `defer="event"` is for standalone SSE streams only and **halts** under
  non-streaming `outString()`. The preview does not use `Zpte::stream()` /
  `Zpte::outStream()` and is not a streaming renderer
- **Fallback highlighting (VSCode-specific)**: TextMate grammar — directives/outputs/
  template comments in distinct colors, with a CSS `{color:red}` lookahead guard;
  under custom delimiters LSP semanticTokens take over (server 0.2.0+)
- **Structure snippets**: 31 skeletons such as zpte-if / zpte-loop / zpte-foreach /
  zpte-switch / zpte-props / zpte-componentcache / zpte-componentdefer (triggered by
  the `zpte-` prefix)
- **Editing aids**: language-configuration comment toggling, bracket matching, auto closing

## Dependencies

- `vscode-languageclient` (**the only runtime dependency**, Microsoft's official LSP
  client npm package): handles the server process lifecycle, LSP protocol frame
  encoding/decoding, capability negotiation, and consumption of semanticTokens
  dynamicRegistration. The zero-dependency principle was broken at 0.5.0 — this package
  is the industry-standard implementation (an accepted cost of the single semantic
  backend), and in exchange the drift between seven inline providers and the server's
  dual implementations dropped to zero
- The server process needs `php` available on PATH (or set `zpte.phpPath`);
  structural diagnostics require the engine's Template.php (set `zpte.enginePath`,
  or the server falls back by sibling layout)

## Configuration (settings.json)

| Key | Default | Description |
|---|---|---|
| `zpte.phpPath` | `"php"` | Path to the PHP executable (shared by the language server and the render preview) |
| `zpte.enginePath` | `""` | Absolute path to the engine's `Template.php`: sent to the server via initializationOptions (structural diagnostics); also used by the preview; when empty, the server falls back by sibling layout |
| `zpte.tplDir` | `""` | Template root directory: sent to the server (basis for definition jumps); used by the render preview as the engine's tplDir (an empty value makes the preview prompt for configuration) |
| `zpte.serverPath` | `""` | External zpte-language-server directory (development/debugging): when non-empty, launches `<that dir>/bin/zpte-lsp`; when empty, uses the bundled artifact in `server/` |
| `zpte.previewVars` | `"{}"` | Template variables injected into the render preview (JSON object string) |
| `zpte.delimiters.logicLeft` | `"<!--{"` | Left delimiter of logic directives (sent to the server via initializationOptions, consistent with the engine constants) |
| `zpte.delimiters.logicRight` | `"}-->"` | Right delimiter of logic directives |
| `zpte.delimiters.varLeft` | `"{"` | Left delimiter of variable output |
| `zpte.delimiters.varRight` | `"}"` | Right delimiter of variable output |

Configuration changes (`zpte.*`) take effect by restarting the language server
(initializationOptions are sent once at initialize time).

## Commands

| Command | Title | Description |
|---|---|---|
| `zpte.preview` | ZPTE: Render Preview Current Template | Spawns php and renders the current document via the engine's non-streaming `outString()`, shown in a sandboxed Webview; same button on the editor title bar (visible for zpte/html); render failures are shown in an error panel inside the Webview |

## Build / Install / Verify

```bash
npm install                # installs vscode-languageclient (with package-lock)
npm run build-server       # copies ../zpte-language-server bin/ src/ data/ → server/
node scripts/check-structure.mjs   # structure self-check (contribution points + server artifacts + zero dual-implementation remnants)
node scripts/smoke-grammar.mjs     # TextMate grammar smoke (lookaround + directive/attribute boundaries)
node scripts/smoke-lsp.mjs         # LSP end-to-end smoke (real JSON-RPC × bundled artifacts)
node scripts/smoke-e46.mjs         # render preview smoke (real engine php process)
npx @vscode/vsce package   # package the vsix (server/ and node_modules ship with it)
code --install-extension zpte-templates-0.7.1.vsix
```

See `server/BUILD-INFO.txt` for the server artifact version (source repo/commit/copy time).

### Associated template files

The extension registers the `zpte` language, associated with both `.zpte` and `.zpte.htm`
by default:

- **`.zpte.htm` (recommended for new examples and templates)**: keeps the `.htm` form so
  it can be opened directly in a browser for preview, while still being recognized as the
  dedicated `zpte` file type in the editor (syntax highlighting, LSP, snippets, and render
  preview work out of the box).
- **`.zpte`**: also recognized as `zpte` by default; suitable for pure-IDE projects that
  do not need a browser-openable `.htm` suffix.
- **Plain `.htm`**: not taken over automatically, so regular HTML files are unaffected.
  ZPTE templates using `.htm` can be associated manually as needed (settings.json):

```json
{
  "files.associations": {
    "**/templates/**/*.htm": "zpte"
  }
}
```

## Syntax at a glance

```html
<!--{if $a > 5}-->...<!--{elseif $b is not empty}-->...<!--{else}-->...<!--{/if}-->
<!--{loop $rows as $row}-->{$row.name|escape}<!--{loop-else}-->empty<!--{/loop}-->
<!--{trans key="welcome" name="$user"}-->
```

For the full syntax see `docs/syntax.md` in the engine repository.

## Known limitations

- **Semantic behavior is bound to the server version**: diagnostic timing (open/change
  push), completion items, hover documentation, and jump rules are all decided by
  zpte-language-server — upgrading the server takes effect for all consumers at once;
  the extension does not tune parameters separately
- **semanticTokens awaits server 0.2.0**: the semantic-highlighting consumer side is
  ready (dynamicRegistration) and activates automatically once the server declares the
  capability; until then, expression-internal coloring under custom delimiter
  combinations relies on TextMate with default delimiters (the same known gap as
  before 0.4.0)
- **Config hot reload**: `zpte.*` changes take effect by restarting the language server
  (the server only reads initializationOptions); diagnostics/completion are briefly
  unavailable during the restart window
- **Render preview**: calls the engine's **non-streaming** `outString()` (not
  `Zpte::stream()`); loads `plugins/builtin.php` and `plugins/component-defer.php` only
  when present in the engine directory; renders from on-disk content or debounced
  unsaved content via a temporary file; the compile cache lives in the system temp
  directory `zpte-vscode-preview-cache`; the Webview enables scripts only for the
  per-render nonce bootstrap script (`enableScripts: true`, diagnostics jump / live
  reload via `postMessage`) and allows no local resources, so relative-path assets in
  template output are not resolved or loaded; defer is non-streaming (`append` content
  is appended at PHP shutdown after the main output; `script` defaults to disabled via
  `tpl_defer_allow_script` and emits a disabled marker; `defer="event"` halts under
  non-streaming `outString()`); `zpte.previewVars` must be a JSON object string
- **Definition jump shape** (server implementation): `include` uses the bare
  PHP-file-path form (the engine does not support the `file="…"` attribute form);
  dynamic paths containing `$` are not jumped; jumps are unavailable when
  `zpte.tplDir` is empty (the server does not fall back to the workspace root —
  semantics differ from the extension's inline era)
- **Completion trigger characters**: `{ | space / -` (the server sends trigger
  characters from data/zpte.json, designed for default delimiters)

## License

MIT

---

[English](#zpte-templates-for-vscode) | 中文

# ZPTE Templates for VSCode（中文版）

ZPTE（Zandy_Template）模板引擎的编辑器支持——**LSP-first 架构**：语义能力由
[zpte-language-server](https://github.com/Zandy/zpte-language-server)
单后端供给（诊断/补全/悬停/定义跳转/大纲/折叠/语义着色），本扩展是标准
LSP client + VSCode 特有能力（渲染预览/TextMate 高亮兜底/片段）。

## 架构

```
                     ┌──────────────────────────────┐
                     │   zpte-language-server（PHP） │  ← 语义能力唯一后端
                     │   bin/zpte-lsp（stdIO JSON-RPC）│     独立仓库、独立演进
                     │   诊断·补全·悬停·定义·大纲·折叠·│
                     │   semanticTokens（0.2.0+）     │
                     └──────────┬───────────────────┘
                                │ LSP 3.17
      ┌─────────────────────────┼─────────────────────────┐
      │                         │                         │
┌─────┴──────────────┐  ┌────────┴────────┐  ┌─────────────┴──────────┐
│ VSCode（本扩展）    │  │ Zed / Neovim /  │  │ JetBrains 等           │
│ vscode-languageclient│ │ 通用 LSP client │  │ LSP 消费端             │
│ + 渲染预览（Webview）│  │ （直接配置拉起） │  │ （LSP Support 插件）   │
│ + TextMate 兜底高亮 │  │                 │  │                        │
└────────────────────┘  └─────────────────┘  └────────────────────────┘
```

| 消费端 | 语义能力 | 集成方式 |
|---|---|---|
| **VSCode（本扩展）** | LSP（server 随扩展打包） | `vscode-languageclient` 官方包 |
| Zed | LSP | `languages` 配置指向 `bin/zpte-lsp` |
| Neovim | LSP | `nvim-lspconfig`/`vim.lsp.start` 拉起 `php bin/zpte-lsp` |
| JetBrains（PhpStorm 等） | LSP（2023.2+ 原生）或 TextMate | LSP Support 插件 / TextMate Bundles 导入 `syntaxes/zpte.tmLanguage.json`（仅高亮） |
| Sublime Text | 仅高亮 | `syntaxes/zpte.tmLanguage.json` 放入 Packages |

server 语义能力的具体形态（诊断错误码、补全条目、悬停文档、定义跳转规则、
semanticTokens legend）以 [zpte-language-server 仓库](https://github.com/Zandy/zpte-language-server)
为准——**扩展不再内嵌任何语言数据或语义实现**（0.5.0 起删除，残留即漂移）。

## 特性

- **语义能力（LSP，server 供给）**：结构诊断（ZPTE1xx：ZPTE100–ZPTE107 / ZPTE110，open/change
  push）、指令/过滤器/is 测试/组件属性/props 类型补全、中英双语文档悬停、include/extends/
  template 路径与 component/embed `name="…"` 路径定义跳转、块配对大纲与折叠、
  semanticTokens（server 0.2.0+ 动态注册，legend `directive/directiveClose/output/filter/string/
  comment-literal`，与 TextMate 叠加）
- **渲染预览（E6，VSCode 特有）**：命令 `zpte.preview`（编辑器标题按钮 +
  命令面板）——按磁盘内容或防抖后的未保存内容（经临时文件）spawn php 调引擎
  **非流式** `outString()` 渲染，Webview 沙箱展示（`enableScripts: true`，CSP
  仅以随机 nonce 放行本次引导脚本 `script-src 'nonce-…'`，`localResourceRoots: []`）；
  引擎目录存在 `plugins/builtin.php` / `plugins/component-defer.php` 时预览自动加载，
  使 component/slot/embed/props、组件 cache 与 defer 语义生效；模板目录
  `zpte.tplDir`、注入变量 `zpte.previewVars`；渲染失败在 Webview 内错误
  面板展示；保存当前预览文档或编辑热刷新自动刷新。非流式 defer 语义：裸
  `defer` / `defer="append"` 在正文保留 `<!--zpte-defer:dN-->` 占位，慢组件内容
  由 PHP **shutdown** 在主输出之后追加；`defer="script"` 默认禁用
  （未开启 `tpl_defer_allow_script`），不输出回填脚本（保留 fallback 内容并追加
  `<!--zpte-defer-disabled:dN-->` 标记）；`defer="event"` 仅用于独立 SSE 端点，
  在非流式 `outString()` 下会明确 **halt**。预览不使用 `Zpte::stream()` /
  `Zpte::outStream()`，不是流式渲染
- **高亮兜底（VSCode 特有）**：TextMate grammar——指令/输出/模板注释分色，
  CSS `{color:red}` lookahead 守卫；自定义定界符下 LSP semanticTokens 接管
  （server 0.2.0+）
- **结构片段**：zpte-if / zpte-loop / zpte-foreach / zpte-switch / zpte-props /
  zpte-componentcache / zpte-componentdefer 等 31 个骨架（前缀 `zpte-` 触发）
- **编辑辅助**：language-configuration 注释切换、括号匹配、自动闭合

## 依赖说明

- `vscode-languageclient`（**唯一运行时依赖**，微软官方 LSP client npm 包）：
  负责server 进程生命周期、LSP 协议帧编解码、能力协商、semanticTokens
  dynamicRegistration 消费。零依赖原则自 0.5.0 打破——该包是业界标准实现
  （语义能力单后端的既定成本），换取七份内联 provider 与 server 的双实现
  漂移归零
- server 进程需要 PATH 中可用的 `php`（或 `zpte.phpPath` 指定）；
  结构诊断需要引擎 Template.php（`zpte.enginePath` 指定，或 server 按
  同级布局回退）

## 配置（settings.json）

| 键 | 默认值 | 说明 |
|---|---|---|
| `zpte.phpPath` | `"php"` | PHP 可执行文件路径（语言服务器与渲染预览共用） |
| `zpte.enginePath` | `""` | 引擎 `Template.php` 绝对路径：经 initializationOptions 下发 server（结构诊断），预览共用；留空时 server 按同级布局回退 |
| `zpte.tplDir` | `""` | 模板根目录：下发 server（定义跳转基准）；渲染预览作为引擎 tplDir（留空时预览提示配置） |
| `zpte.serverPath` | `""` | 外部 zpte-language-server 目录（开发调试）：非空拉起 `<该目录>/bin/zpte-lsp`；留空用内置打包工件 `server/` |
| `zpte.previewVars` | `"{}"` | 渲染预览注入的模板变量（JSON 对象字符串） |
| `zpte.delimiters.logicLeft` | `"<!--{"` | 逻辑指令左定界符（经 initializationOptions 下发 server，与引擎常量一致） |
| `zpte.delimiters.logicRight` | `"}-->"` | 逻辑指令右定界符 |
| `zpte.delimiters.varLeft` | `"{"` | 变量输出左定界符 |
| `zpte.delimiters.varRight` | `"}"` | 变量输出右定界符 |

配置变更（`zpte.*`）会重启语言服务器使其生效（initializationOptions 在
initialize 时一次性下发）。

## 命令

| 命令 | 标题 | 说明 |
|---|---|---|
| `zpte.preview` | ZPTE：渲染预览当前模板 | spawn php 调引擎非流式 `outString()` 渲染当前文档，Webview 沙箱展示；编辑器标题栏同款按钮（zpte/html 可见）；渲染失败在 Webview 内错误面板展示 |

## 构建 / 安装 / 验证

```bash
npm install                # 安装 vscode-languageclient（含 package-lock）
npm run build-server       # 从 ../zpte-language-server 复制 bin/ src/ data/ → server/
node scripts/check-structure.mjs   # 结构自检（贡献点 + server 工件 + 双实现残留为零）
node scripts/smoke-grammar.mjs     # TextMate 语法冒烟（lookaround 与指令/属性边界）
node scripts/smoke-lsp.mjs         # LSP 端到端冒烟（真实 JSON-RPC × 打包工件）
node scripts/smoke-e46.mjs         # 渲染预览冒烟（真实引擎 php 进程）
npx @vscode/vsce package   # 打包 vsix（server/ 与 node_modules 随包分发）
code --install-extension zpte-templates-0.7.1.vsix
```

server 工件版本见 `server/BUILD-INFO.txt`（来源仓库/提交/复制时间）。

### 关联模板文件

扩展注册 `zpte` 语言，默认同时关联 `.zpte` 与 `.zpte.htm` 两种后缀：

- **`.zpte.htm`（新增示例与模板推荐）**：保留 `.htm` 形态，浏览器可直接打开预览，
  同时在编辑器中自动识别为专属 `zpte` 文件类型（语法高亮、LSP、片段与渲染预览开箱即用）。
- **`.zpte`**：同样默认识别为 `zpte` 语言，适合不需要浏览器直开 `.htm` 后缀的纯 IDE 项目。
- **普通 `.htm`**：不自动接管，避免抢占所有 HTML 文件；使用 `.htm` 的 ZPTE 模板可按需
  在 `files.associations` 手动关联（settings.json）：

```json
{
  "files.associations": {
    "**/templates/**/*.htm": "zpte"
  }
}
```

## 语法速览

```html
<!--{if $a > 5}-->...<!--{elseif $b is not empty}-->...<!--{else}-->...<!--{/if}-->
<!--{loop $rows as $row}-->{$row.name|escape}<!--{loop-else}-->空<!--{/loop}-->
<!--{trans key="welcome" name="$user"}-->
```

完整语法见引擎仓库 `docs/syntax.md`。

## 已知限制

- **语义行为与 server 版本绑定**：诊断时机（open/change push）、补全条目、
  悬停文档、跳转规则全部由 zpte-language-server 决定——server 升级即全
  消费端生效，扩展不单独调参
- **semanticTokens 待 server 0.2.0**：语义着色消费端已就绪
  （dynamicRegistration），server 能力声明后自动生效；此前自定义定界符
  组合下表达式内部着色依赖 TextMate 默认定界符（同 0.4.0 前的已知差异）
- **配置热更**：`zpte.*` 变更通过重启语言服务器生效（server 只读
  initializationOptions）；重启窗口期诊断/补全短暂不可用
- **渲染预览**：调用引擎**非流式** `outString()`（非 `Zpte::stream()`）；仅在
  引擎目录存在时加载 `plugins/builtin.php` 与 `plugins/component-defer.php`；按
  磁盘内容或防抖后的未保存内容（经临时文件）渲染；编译缓存在系统临时目录
  `zpte-vscode-preview-cache`；Webview 仅以随机 nonce 放行本次引导脚本
  （`enableScripts: true`，诊断跳转/热刷新经 `postMessage`），不放行本地资源，
  模板输出中的相对路径资源不会解析加载；defer 为非流式（`append` 内容由 PHP
  shutdown 追加在主输出之后；`script` 经 `tpl_defer_allow_script` 默认禁用并输出
  disabled 标记；`defer="event"` 在非流式 `outString()` 下明确 halt）；
  `zpte.previewVars` 须为 JSON 对象字符串
- **定义跳转形态**（server 实现）：`include` 为 PHP 文件裸路径形态（引擎
  不支持 `file="…"` 属性形态）；含 `$` 的动态路径不跳转；`zpte.tplDir`
  留空时跳转不可用（server 端不回退工作区根目录——语义与扩展内联时代不同）
- **补全触发字符**：`{ | 空格 / -`（server 按 data/zpte.json 触发字符下发，
  默认定界符设计）

## License

MIT
