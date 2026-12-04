# ZPTE Templates for VSCode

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

- **语义能力（LSP，server 供给）**：结构诊断（ZTE100–ZTE107，open/change
  push）、指令/过滤器/is 测试补全、中英双语文档悬停、include/extends/
  template 路径定义跳转、块配对大纲与折叠、semanticTokens（server 0.2.0+
  动态注册，legend `directive/directiveClose/output/filter/string/
  commentLiteral`，与 TextMate 叠加）
- **渲染预览（E6，VSCode 特有）**：命令 `zpte.preview`（编辑器标题按钮 +
  命令面板）——当前文档保存后 spawn php 调引擎 `outString` 渲染，Webview
  沙箱展示（`enableScripts: false` + CSP `script-src 'none'`）；模板目录
  `zpte.tplDir`、注入变量 `zpte.previewVars`；渲染失败在 Webview 内错误
  面板展示；保存当前预览文档自动刷新
- **高亮兜底（VSCode 特有）**：TextMate grammar——指令/输出/模板注释分色，
  CSS `{color:red}` lookahead 守卫；自定义定界符下 LSP semanticTokens 接管
  （server 0.2.0+）
- **结构片段**：zpte-if / zpte-loop / zpte-foreach / zpte-switch 等 16 个
  骨架（前缀 `zpte-` 触发）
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
| `zpte.preview` | ZPTE：渲染预览当前模板 | 保存当前文档后 spawn php 调引擎渲染，Webview 沙箱展示；编辑器标题栏同款按钮（zpte/html 可见）；渲染失败在 Webview 内错误面板展示 |

## 构建 / 安装 / 验证

```bash
npm install                # 安装 vscode-languageclient（含 package-lock）
npm run build-server       # 从 ../zpte-language-server 复制 bin/ src/ data/ → server/
node scripts/check-structure.mjs   # 结构自检（贡献点 + server 工件 + 双实现残留为零）
node scripts/smoke-lsp.mjs         # LSP 端到端冒烟（真实 JSON-RPC × 打包工件）
node scripts/smoke-e46.mjs         # 渲染预览冒烟（真实引擎 php 进程）
npx @vscode/vsce package   # 打包 vsix（server/ 与 node_modules 随包分发）
code --install-extension zpte-templates-0.5.2.vsix
```

server 工件版本见 `server/BUILD-INFO.txt`（来源仓库/提交/复制时间）。

### 关联模板文件

扩展注册 `zpte` 语言（默认关联 `.zpte` 后缀）。ZPTE 模板通常是 `.htm`——
为免抢占所有 HTML 文件，请按需关联（settings.json）：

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
- **渲染预览**：按磁盘内容渲染（触发前自动保存）；编译缓存在系统临时目录
  `zpte-vscode-preview-cache`；Webview 禁用脚本且不放行本地资源，模板输出
  中的相对路径资源不会解析加载；`zpte.previewVars` 须为 JSON 对象字符串
- **定义跳转形态**（server 实现）：`include` 为 PHP 文件裸路径形态（引擎
  不支持 `file="…"` 属性形态）；含 `$` 的动态路径不跳转；`zpte.tplDir`
  留空时跳转不可用（server 端不回退工作区根目录——语义与扩展内联时代不同）
- **补全触发字符**：`{ | 空格 / -`（server 按 data/zpte.json 触发字符下发，
  默认定界符设计）

## License

MIT
