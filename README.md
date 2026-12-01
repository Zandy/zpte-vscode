# ZPTE Templates for VSCode

ZPTE（Zandy_Template）模板引擎的编辑器支持：语法高亮 + 结构片段 + 智能补全与悬停文档 + 引擎结构诊断 + 定界符感知 + 大纲与折叠 + 定义跳转 + 渲染预览。

## 特性

- **指令高亮**：`<!--{...}-->` 指令体分色（指令名/is 测试/变量/字符串/属性键）
- **输出高亮**：`{$var}`、`{$v|filter}`、`{echo expr}`、`{date "Y-m-d"}`、`{CONST}`——lookahead 守卫不误吞 CSS 的 `{color:red}`
- **模板注释**：`<!--{* ... *}-->` 注释着色
- **结构片段**：zpte-if / zpte-loop / zpte-foreach / zpte-switch / zpte-trans / zpte-template-with / zpte-extends 等 16 个骨架（前缀 `zpte-` 触发）
- **编辑辅助**：注释切换、括号匹配、自动闭合
- **指令补全**：`<!--{` 之后补全全部指令（含 `/if` 等闭合标签），块级指令插入参数占位
- **过滤器补全**：`{$var|` 之后补全内置与按需插件过滤器
- **is 测试补全**：`is ` 之后补全 11 种测试类型
- **悬停文档**：悬停指令 / 过滤器 / is 类型即显示中英双语说明、语法、参数与示例
- **结构诊断（E1）**：打开/保存 `.zpte` 与 `.html` 文档时调用引擎
  `Zandy_Template::validateDetailed()`（ZTE100–ZTE107 错误码），诊断带行号、
  修复建议与错误码；php 进程失败/超时（5s）时静默降级并在输出通道 `zpte`
  记录日志。由 `zpte.enginePath` 启用（默认禁用）
- **定界符感知（E2）**：自定义定界符组合（如 `[% %]` + `{$ $}`、`{ }` 同位）
  时自动启用 SemanticTokensProvider 补充着色，支持引擎文档的全部组合形态
  （分离/同位/包含，消歧规则与引擎一致）；默认组合时自动停用（TextMate 兜底）
- **文档大纲（E3）**：块配对层级大纲——if/loop/switch/macro/block 等块指令、
  elseif/else/case/default 等分支标记按语义 SymbolKind 展示，顶层为模板名
- **代码折叠（E5）**：块起止行折叠区间 + literal 保护区折叠 + 跨行模板注释折叠
- **定义跳转（E4）**：`<!--{template child.htm}-->`、`<!--{extends base.htm}-->`
  （含引号形态）、`<!--{include helper.php}-->` / `<!--{include_once …}-->`
  光标在路径上跳到 tplDir 下对应文件（相对 tplDir 根解析、无扩展名自动补
  `.htm`（template/extends）、支持子目录）；`<!--{call name="x"}-->` 宏名
  跳到同文档 `<!--{macro name="x"}-->` 定义处。目标不存在/动态路径/literal
  内静默不跳转。基准目录 `zpte.tplDir`，留空回退工作区根目录
- **渲染预览（E6）**：命令 `zpte.preview`（编辑器标题按钮 + 命令面板）——
  当前文档保存后 spawn php 调引擎 `outString` 渲染，Webview 沙箱展示
  （`enableScripts: false` + CSP `script-src 'none'`）；模板目录
  `zpte.tplDir`、注入变量 `zpte.previewVars`；渲染失败（引擎 halt/超时/
  变量 JSON 非法）在 Webview 内错误面板展示，保存当前预览文档自动刷新

## 配置（settings.json）

| 键 | 默认值 | 说明 |
|---|---|---|
| `zpte.phpPath` | `"php"` | PHP 可执行文件路径（诊断与渲染预览用），绝对路径或 PATH 中的命令名 |
| `zpte.enginePath` | `""` | 引擎 `Template.php` 绝对路径，指向后启用结构诊断与渲染预览；留空禁用 |
| `zpte.tplDir` | `""` | 模板根目录（绝对路径）。定义跳转按其解析路径（留空回退工作区根目录）；渲染预览将其作为引擎 `tplDir`（留空时预览提示配置） |
| `zpte.previewVars` | `"{}"` | 渲染预览注入的模板变量（JSON 对象字符串，如 `{"name":"ZPTE"}`），渲染时作为 `outString` 的 vars 传入 |
| `zpte.delimiters.logicLeft` | `"<!--{"` | 逻辑指令左定界符（须与引擎 `ZANDY_TEMPLATE_DELIMITER_LOGIC_LEFT` 一致） |
| `zpte.delimiters.logicRight` | `"}-->"` | 逻辑指令右定界符（须与引擎常量一致） |
| `zpte.delimiters.varLeft` | `"{"` | 变量输出左定界符（须与引擎常量一致） |
| `zpte.delimiters.varRight` | `"}"` | 变量输出右定界符（须与引擎常量一致） |

典型配置（方括号定界符模板项目）：

```json
{
  "zpte.enginePath": "/var/www/myapp/vendor/zandy/php-template-engine/Template.php",
  "zpte.delimiters": {
    "logicLeft": "[%",
    "logicRight": "%]",
    "varLeft": "{$",
    "varRight": "$}"
  }
}
```

## 命令

| 命令 | 标题 | 说明 |
|---|---|---|
| `zpte.preview` | ZPTE：渲染预览当前模板 | 保存当前文档后 spawn php 调引擎渲染（模板目录 `zpte.tplDir`、变量 `zpte.previewVars`），结果在旁边栏 Webview 沙箱展示；编辑器标题栏有同款按钮（zpte/html 文档可见）。渲染失败在 Webview 内错误面板展示；保存当前预览文档自动刷新 |

## 配置示例（渲染预览 + 定义跳转）

```json
{
  "zpte.enginePath": "/var/www/myapp/vendor/zandy/php-template-engine/Template.php",
  "zpte.tplDir": "/var/www/myapp/templates",
  "zpte.previewVars": "{\"title\":\"预览标题\"}"
}
```

## 安装

### VSCode（vsix 侧载）

```bash
# 构建（需 Node.js 与 @vscode/vsce）
npx @vscode/vsce package
# 安装
code --install-extension zpte-templates-0.4.0.vsix
```

### 数据漂移检测

`data/zpte.json` 是补全与悬停的唯一数据源。引擎仓库更新指令或过滤器后，
运行检测脚本核对（默认查找同级的 `../php-template-engine`）：

```bash
node scripts/check-data.mjs                 # 或 npm run check-data
node scripts/check-data.mjs /path/to/engine # 显式指定引擎仓库
```

### 结构自检

package.json 贡献点与实现的一致性（配置键、语义 token 图例、provider 注册）
由静态自检脚本把关：

```bash
node scripts/check-structure.mjs            # 或 npm run check-structure
```

### 冒烟测试（E4/E6 端到端）

定义跳转与渲染预览提供永久冒烟脚本（vscode 桩 + 真实引擎 php 进程，
需 PATH 中有 php）：

```bash
node scripts/smoke-e46.mjs
```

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

### JetBrains IDE（PhpStorm 等）

无需独立插件——Settings → Editor → **TextMate Bundles** 导入本仓库的
`syntaxes/zpte.tmLanguage.json` 即可获得同款高亮（TextMate 一份工件三平台通吃）。

### Sublime Text

`syntaxes/zpte.tmLanguage.json` 直接放入 Packages 目录即可。

## 语法速览

```html
<!--{if $a > 5}-->...<!--{elseif $b is not empty}-->...<!--{else}-->...<!--{/if}-->
<!--{loop $rows as $row}-->{$row.name|escape}<!--{loop-else}-->空<!--{/loop}-->
<!--{trans key="welcome" name="$user"}-->
```

完整语法见引擎仓库 `docs/syntax.md`。

## 已知限制

- **高亮定界符**：TextMate grammar 按**默认定界符**（`<!--{ }-->` + `{ }`）静态
  编译；自定义定界符组合下由 SemanticTokensProvider 接管 ZPTE 结构着色——
  指令名、闭合标签、输出、过滤器、字符串、模板注释可着色，HTML/CSS/JS 保持
  TextMate 配色，但指令体中的变量与 is 测试等表达式内部为文本色（语义层未
  覆盖的区域）。默认组合时无此差异
- **补全与悬停定界符**：补全触发字符（`{ | 空格 / -`）与区域判定仍按默认
  定界符设计，自定义定界符下补全/悬停不感知（大纲/折叠/诊断均定界符感知）
- **诊断定界符**：诊断结果反映引擎 `Template.php` 自身的定界符常量（引擎文件
  顶部可预定义），与扩展的 `zpte.delimiters.*` 展示配置解耦；诊断读取**已保存**
  的文件内容（打开/保存时刷新，编辑中不实时校验）
- **同位形态边界**：逻辑与输出同形（如都为 `{ }`）时，输出形态识别遵循引擎
  规则（`{$v}`/`{CONST}`/`{echo}` 等），静态文本中的花括号需配平，与引擎约束一致
- **定义跳转路径形态**：`include` 为 PHP 文件裸路径形态（`<!--{include
  helper.php}-->`，引擎不支持 `file="…"` 属性形态，跳转同样只认裸路径）；
  含 `$` 的动态路径与 `<!--{macro x}-->` 简写调用形态（引擎不支持）均不跳转；
  宏跳转只在**同一文档**内匹配 `call name="x"` → `macro name="x"`（引擎宏
  注册表按模板文件独立）。`zpte.tplDir` 留空时跳转基准回退工作区根目录 →
  文档目录，跨目录模板工程建议显式配置
- **渲染预览**：按磁盘内容渲染（触发前自动保存）；编译缓存在系统临时目录
  `zpte-vscode-preview-cache`；Webview 禁用一切脚本且不放行本地资源，
  模板输出中的相对路径资源（css/img）不会被解析加载；`zpte.previewVars`
  须为 JSON 对象字符串

## License

MIT
