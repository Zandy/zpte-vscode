# Changelog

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
