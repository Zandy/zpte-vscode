# ZPTE Templates for VSCode

ZPTE（Zandy_Template）模板引擎的编辑器支持：语法高亮 + 结构片段 + 智能补全与悬停文档。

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

## 安装

### VSCode（vsix 侧载）

```bash
# 构建（需 Node.js 与 @vscode/vsce）
npx @vscode/vsce package
# 安装
code --install-extension zpte-templates-0.2.0.vsix
```

### 数据漂移检测

`data/zpte.json` 是补全与悬停的唯一数据源。引擎仓库更新指令或过滤器后，
运行检测脚本核对（默认查找同级的 `../php-template-engine`）：

```bash
node scripts/check-data.mjs                 # 或 npm run check-data
node scripts/check-data.mjs /path/to/engine # 显式指定引擎仓库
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

## License

MIT
