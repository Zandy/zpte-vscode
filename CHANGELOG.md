# Changelog

## 0.1.0（2026-12-01）

首个版本（T3 MVP：L0 语法高亮 + L1 编辑辅助）：

- TextMate grammar：指令注释 / 花括号输出 / 模板注释分色，
  CSS `{prop:value}` lookahead 守卫
- is 测试 9 类型高亮（empty/null/array/object/int/string/bool/float/numeric）
- 16 个结构片段（zpte- 前缀）：if/loop/foreach/for/switch/trans/literal/
  autoescape/template(with)/extends/cache/comment
- language-configuration：注释切换 / 括号匹配 / 自动闭合
- 语言 id `zpte`（默认关联 .zpte；.htm 经 files.associations 按需关联）
