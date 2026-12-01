'use strict';

/**
 * VSCode API 桩（scripts/smoke-e46.mjs 用，mock 对象）
 *
 * 0.5.0 起 E4 定义跳转已迁 LSP 后端（断言由 scripts/smoke-lsp.mjs 覆盖），
 * 冒烟只剩 E6 渲染预览的纯函数断言（renderTemplate / buildPreviewHtml /
 * buildErrorHtml / resolveTemplateName）——这些函数不触碰 vscode API，
 * 桩只需满足 preview.js 顶层的 require('vscode') 可解析。
 *
 * 注入方式：冒烟脚本通过 Module._resolveFilename 把 require('vscode')
 * 重定向到本文件，不污染仓库依赖。
 */

module.exports = {};
