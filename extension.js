'use strict';

/**
 * ZPTE 模板语言 IDE 支持（T3 工具链 L2→L3 层，0.4.0）
 *
 * 语言能力一览：
 *   1. 补全（E2 之前既有）：指令 / 过滤器 / is 测试（providers/completion.js）
 *   2. 悬停文档（既有）：指令 / 过滤器 / is 类型（providers/hover.js）
 *   3. 结构诊断（E1）：spawn php 调引擎 validateDetailed，打开/保存时刷新
 *      （providers/diagnostics.js；由 zpte.enginePath 启用，默认禁用）
 *   4. 定界符感知着色（E2）：自定义定界符组合时注册 SemanticTokensProvider
 *      （providers/semantic-tokens.js；默认组合走 TextMate 兜底）
 *   5. 文档大纲（E3）：块配对层级 Symbol（providers/document-symbols.js）
 *   6. 代码折叠（E5）：块起止行 + literal 保护区 + 跨行注释
 *      （providers/folding-ranges.js）
 *   7. 定义跳转（E4）：include/extends/template 路径跳模板文件、call 宏名
 *      跳同文档 macro 定义（providers/definition.js；基准目录 zpte.tplDir，
 *      留空回退工作区根目录）
 *   8. 渲染预览（E6）：命令 zpte.preview + 编辑器标题按钮，spawn php 调引擎
 *      outString 渲染当前模板，Webview 沙箱展示（providers/preview.js；
 *      模板目录 zpte.tplDir、变量 zpte.previewVars，保存自动刷新）
 *
 * 共享底座：providers/common.js（数据视图）、providers/scanner.js（定界符
 * 配置解析与文档扫描）。全部清单来自 data/zpte.json（唯一数据源，漂移由
 * scripts/check-data.mjs 检测，结构贡献点由 scripts/check-structure.mjs 校验）。
 * 运行时不依赖 VSCode API 之外的任何第三方包。
 */

const vscode = require('vscode');
const { LANGUAGE_ID, TRIGGER_CHARACTERS } = require('./providers/common');
const { ZpteCompletionProvider } = require('./providers/completion');
const { ZpteHoverProvider } = require('./providers/hover');
const { ZpteDiagnosticPipeline } = require('./providers/diagnostics');
const { SemanticTokensRegistration } = require('./providers/semantic-tokens');
const { ZpteDocumentSymbolProvider } = require('./providers/document-symbols');
const { ZpteFoldingRangeProvider } = require('./providers/folding-ranges');
const { ZpteDefinitionProvider } = require('./providers/definition');
const { ZptePreviewController } = require('./providers/preview');

/**
 * 扩展激活入口
 * @param {vscode.ExtensionContext} context 扩展上下文
 */
function activate(context) {
  const selector = { language: LANGUAGE_ID };

  context.subscriptions.push(
    // 补全 + 悬停（触发字符按默认定界符设计，见 README 已知限制）
    vscode.languages.registerCompletionItemProvider(
      selector,
      new ZpteCompletionProvider(),
      ...TRIGGER_CHARACTERS
    ),
    vscode.languages.registerHoverProvider(selector, new ZpteHoverProvider()),
    // E3 文档大纲 / E5 代码折叠（定界符感知，仅 zpte 语言）
    vscode.languages.registerDocumentSymbolProvider(selector, new ZpteDocumentSymbolProvider()),
    vscode.languages.registerFoldingRangeProvider(selector, new ZpteFoldingRangeProvider()),
    // E4 定义跳转（路径/宏名语义对齐引擎，定界符感知）
    vscode.languages.registerDefinitionProvider(selector, new ZpteDefinitionProvider())
  );

  // E2 语义 token：自定义定界符组合时动态注册，默认组合时注销（TextMate 兜底）
  new SemanticTokensRegistration(selector).register(context);

  // E1 结构诊断：open/save 触发 spawn php，close 清除（目标语言判定在 pipeline 内部）
  new ZpteDiagnosticPipeline().register(context);

  // E6 渲染预览：命令 zpte.preview + 标题按钮（package.json contributes.menus），
  // 保存当前预览文档自动刷新
  new ZptePreviewController().register(context);
}

/**
 * 扩展停用入口（订阅随 context 自动释放）
 */
function deactivate() {}

module.exports = { activate, deactivate };
