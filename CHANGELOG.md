# Changelog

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
