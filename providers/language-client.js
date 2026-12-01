'use strict';

/**
 * LSP client 装配（0.5.0，语义能力单后端）
 *
 * 架构裁定（业界标准）：语义能力（诊断/补全/悬停/定义/大纲/折叠/语义着色）
 * 由独立后端 zpte-language-server（PHP，stdIO JSON-RPC 2.0）供给；本扩展是
 * 标准 LSP client（vscode-languageclient 官方包），不再内联实现任何语义
 * provider——扩展内 providers/completion|hover|definition|document-symbols|
 * folding-ranges|diagnostics|semantic-tokens 的双实现随本次迁移删除。
 *
 * server 拉起：`php <server 入口>`（zpte.phpPath 复用，诊断/预览同一 php）。
 * server 定位优先级：
 *   1. zpte.serverPath 非空 → `<serverPath>/bin/zpte-lsp`（开发调试用外部 server）；
 *   2. 否则 → 打包内置工件 `<extension>/server/bin/zpte-lsp`
 *      （由 scripts/build-server.mjs 从 zpte-language-server 仓库复制）。
 *
 * initializationOptions（与 server 的共享契约，schema 两边一致）：
 *   { zpte: { tplDir, enginePath, delimiters: { logicLeft, logicRight, varLeft, varRight } } }
 * server 0.2.0 起贯通 delimiters；0.1.x 忽略未知键（向前兼容传法）。
 *
 * semanticTokens 消费：vscode-languageclient 默认声明 dynamicRegistration
 * 能力——server 0.2.0 就绪后动态注册（workspace/semanticTokens/refresh）即
 * 自动生效，legend 由 server 下发（tokenTypes: directive/directiveClose/
 * output/filter/string/commentLiteral），扩展零代码、与 TextMate 叠加
 * （LSP 标准行为 augmentsSyntaxTokens）。本文件无需任何 token 相关代码。
 *
 * 失败面：php 不可用 / server 工件缺失 → 友好错误提示（含「打开设置」/
 * 「重新构建」动作），不抛异常中止激活；渲染预览（VSCode 特有）不受影响。
 */

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { LanguageClient, TransportKind } = require('vscode-languageclient');

/** client id（workspace storage 与遥测标识用） */
const CLIENT_ID = 'zpteLanguageServer';

/** 输出通道名（Output 面板可见） */
const OUTPUT_CHANNEL_NAME = 'ZPTE Language Server';

/**
 * documentSelector：与 server 语言范围一致（zpte 语言 + 关联为 html 的模板）
 */
const DOCUMENT_SELECTOR = [{ language: 'zpte' }, { language: 'html', scheme: 'file' }];

/**
 * 组装 initializationOptions（共享契约，见文件头）
 * @returns {{zpte:{tplDir:string,enginePath:string,delimiters:{logicLeft:string,logicRight:string,varLeft:string,varRight:string}}}} 初始化选项
 */
function buildInitializationOptions() {
  const config = vscode.workspace.getConfiguration('zpte');
  const delimiters = config.get('delimiters') || {};
  return {
    zpte: {
      tplDir: String(config.get('tplDir') || ''),
      enginePath: String(config.get('enginePath') || ''),
      delimiters: {
        logicLeft: String(delimiters.logicLeft || '<!--{'),
        logicRight: String(delimiters.logicRight || '}-->'),
        varLeft: String(delimiters.varLeft || '{'),
        varRight: String(delimiters.varRight || '}'),
      },
    },
  };
}

/**
 * 解析 server 入口：zpte.serverPath 优先，否则打包内置 server/
 * @param {vscode.ExtensionContext} context 扩展上下文
 * @returns {{entry:string,bundled:boolean}} 入口绝对路径与是否内置工件
 */
function resolveServerEntry(context) {
  const config = vscode.workspace.getConfiguration('zpte');
  const serverPath = String(config.get('serverPath') || '').trim();
  if (serverPath) {
    return { entry: path.join(serverPath, 'bin', 'zpte-lsp'), bundled: false };
  }
  return { entry: path.join(context.extensionUri.fsPath, 'server', 'bin', 'zpte-lsp'), bundled: true };
}

/**
 * 启动前体检：php 可执行 + server 入口存在（失败给中文提示，不抛异常）
 * @param {string} phpPath zpte.phpPath
 * @param {string} entry server 入口路径
 * @param {boolean} bundled 是否内置工件
 * @returns {{ok:boolean,message?:string}} 体检结果
 */
function preflight(phpPath, entry, bundled) {
  let version;
  try {
    version = spawnSync(phpPath, ['-v'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  } catch (error) {
    return { ok: false, message: `无法启动 PHP（zpte.phpPath="${phpPath}"）：${error.message}` };
  }
  if (version.error || version.status !== 0) {
    const detail = version.error ? version.error.message : String(version.stderr || '').split('\n')[0];
    return { ok: false, message: `PHP 不可用（zpte.phpPath="${phpPath}"，语言服务器无法启动）：${detail}` };
  }
  if (!fs.existsSync(entry)) {
    return {
      ok: false,
      message: bundled
        ? '内置语言服务器工件缺失（server/bin/zpte-lsp）——请在扩展仓库运行 npm run build-server 重新构建。'
        : `外部语言服务器入口不存在（zpte.serverPath="${path.dirname(path.dirname(entry))}"）——请检查配置。`,
    };
  }
  return { ok: true };
}

/**
 * 装配 LanguageClient（不自动 start——调用方决定启动时机）
 * @param {vscode.ExtensionContext} context 扩展上下文
 * @returns {Promise<LanguageClient|null>} client（体检失败时弹中文提示并返回 null）
 */
async function createLanguageClient(context) {
  const config = vscode.workspace.getConfiguration('zpte');
  const phpPath = String(config.get('phpPath') || 'php');
  const { entry, bundled } = resolveServerEntry(context);

  const check = preflight(phpPath, entry, bundled);
  if (!check.ok) {
    const actions = [];
    if (check.message.indexOf('PHP') === 0) {
      actions.push('打开设置');
    }
    const choice = await vscode.window.showErrorMessage(check.message, ...actions);
    if (choice === '打开设置') {
      vscode.commands.executeCommand('workbench.action.openSettings', 'zpte.phpPath');
    }
    return null;
  }

  const serverOptions = {
    command: phpPath,
    args: [entry],
    transport: TransportKind.stdio,
  };
  const clientOptions = {
    documentSelector: DOCUMENT_SELECTOR,
    // server 0.1.x 只读 initializationOptions：配置生效走 onDidChangeConfiguration 重启（extension.js）
    synchronize: { configurationSection: 'zpte' },
    initializationOptions: buildInitializationOptions(),
    outputChannelName: OUTPUT_CHANNEL_NAME,
  };
  return new LanguageClient(CLIENT_ID, OUTPUT_CHANNEL_NAME, serverOptions, clientOptions);
}

module.exports = {
  CLIENT_ID,
  OUTPUT_CHANNEL_NAME,
  DOCUMENT_SELECTOR,
  buildInitializationOptions,
  resolveServerEntry,
  preflight,
  createLanguageClient,
};
