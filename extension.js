'use strict';

/**
 * ZPTE 模板语言 IDE 支持——LSP-first 架构（0.5.0）
 *
 * 业界标准架构：语义能力单后端化。诊断/补全/悬停/定义/大纲/折叠/语义着色
 * 全部由独立后端 zpte-language-server（PHP，stdIO JSON-RPC）供给，本扩展是
 * 标准 LSP client（vscode-languageclient 官方包）+ VSCode 特有能力的组合：
 *
 *   1. LSP client（providers/language-client.js）：拉起 `php server/bin/zpte-lsp`
 *      （zpte.phpPath 复用；zpte.serverPath 可指向外部 server），初始化选项按
 *      共享契约从 configuration 组装（zpte.tplDir / zpte.enginePath /
 *      zpte.delimiters.*）。semanticTokens 由 vscode-languageclient 默认的
 *      dynamicRegistration 消费——server 0.2.0 就绪后自动生效（legend 由
 *      server 下发，与 TextMate 叠加为 LSP 标准行为），扩展零代码。
 *   2. 渲染预览（E6，VSCode 特有，不经 LSP）：providers/preview.js
 *      （命令 zpte.preview + Webview 沙箱，spawn php 调引擎 outString）。
 *   3. 清单贡献（静态，零代码）：TextMate grammar（高亮兜底）/ 片段 /
 *      language-configuration。
 *
 * 0.4.0 及之前的内联语义 provider（completion/hover/definition/
 * document-symbols/folding-ranges/diagnostics/semantic-tokens/common/scanner）
 * 已全部删除——漂移风险归零，行为与 server 版本绑定（见 CHANGELOG 0.5.0）。
 *
 * server 工件随扩展打包（server/ 目录，scripts/build-server.mjs 从
 * zpte-language-server 仓库复制）；server 仓库另被 Zed/Neovim/JetBrains 等
 * 通用 LSP client 直接消费（README 架构章节有消费矩阵）。
 */

const vscode = require('vscode');
const { createLanguageClient } = require('./providers/language-client');
const { ZptePreviewController } = require('./providers/preview');

/**
 * 扩展激活入口
 * @param {vscode.ExtensionContext} context 扩展上下文
 */
function activate(context) {
  // 1) LSP client：语义能力单后端（体检失败时返回 null，预览不受影响）
  createLanguageClient(context)
    .then((client) => {
      if (!client) {
        return;
      }
      context.subscriptions.push(client);
      client.start();

      // zpte.* 配置变更 → 重启 server（initializationOptions 在 initialize
      // 时一次性下发，server 0.1.x 不做运行时配置热更）
      context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
          if (event.affectsConfiguration('zpte') && client.isRunning()) {
            client.restart();
          }
        })
      );
    })
    .catch((error) => {
      // LanguageClient 构造异常兜底：中文提示，不中断扩展其余能力
      vscode.window.showErrorMessage(`ZPTE 语言服务器启动失败：${error.message}`);
    });

  // 2) 渲染预览（VSCode 特有，不经 LSP）
  new ZptePreviewController().register(context);
}

/**
 * 扩展停用入口（LanguageClient 随 context.subscriptions 自动 stop/dispose）
 */
function deactivate() {}

module.exports = { activate, deactivate };
