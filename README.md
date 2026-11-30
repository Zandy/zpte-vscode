# ZPTE Templates for VSCode

ZPTE（Zandy_Template）模板引擎的编辑器支持：语法高亮 + 结构片段。

## 特性

- **指令高亮**：`<!--{...}-->` 指令体分色（指令名/is 测试/变量/字符串/属性键）
- **输出高亮**：`{$var}`、`{$v|filter}`、`{echo expr}`、`{date "Y-m-d"}`、`{CONST}`——lookahead 守卫不误吞 CSS 的 `{color:red}`
- **模板注释**：`<!--{* ... *}-->` 注释着色
- **结构片段**：zpte-if / zpte-loop / zpte-foreach / zpte-switch / zpte-trans / zpte-template-with / zpte-extends 等 16 个骨架（前缀 `zpte-` 触发）
- **编辑辅助**：注释切换、括号匹配、自动闭合

## 安装

### VSCode（vsix 侧载）

```bash
# 构建（需 Node.js 与 @vscode/vsce）
npx @vscode/vsce package
# 安装
code --install-extension zpte-templates-0.1.0.vsix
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
