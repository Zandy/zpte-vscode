'use strict';

/**
 * 渲染预览（E6，Webview）
 *
 * 预览管线：当前文档保存 → spawn php 子进程调引擎渲染 → stdout 捕获 →
 * Webview 展示 HTML。渲染核心为纯函数 renderTemplate（不触碰 vscode API），
 * 冒烟脚本 scripts/smoke-e46.mjs 直接复用做端到端断言。
 *
 * 引擎调用（实例 API，v1.9+ 推荐形态）：
 *   $engine = new Zandy_Template_Engine(array('tplDir' => <zpte.tplDir>, 'cacheDir' => <临时目录>));
 *   echo $engine->outString($name, $vars);
 * 模板名 = 文档路径相对 zpte.tplDir 的相对路径（正斜杠）；vars 来自
 * zpte.previewVars（JSON 字符串）。编译缓存放在系统临时目录
 * `zpte-vscode-preview-cache`（由 PHP 侧按需创建，不污染工作区）。
 *
 * 容错策略（不弹系统错误轰炸）：
 *   - tplDir / enginePath 未配置 → 信息提示（含「打开设置」动作）；
 *   - 文档不在 tplDir 内 / previewVars 非法 JSON → Webview 内错误面板；
 *   - 引擎 halt（退出码 255，消息在 stdout）/ php 进程失败 / 超时（10s）/
 *     stderr 输出 → Webview 内错误面板（错误文本经 HTML 转义）。
 *
 * Webview 安全：
 *   - enableScripts: false（禁用一切脚本）+ localResourceRoots: []（不放行本地资源）；
 *   - CSP：default-src 'none'; img-src data: https:; style-src 'unsafe-inline';
 *     script-src 'none'——只展示渲染结果（模板输出常带内联样式，允许之）。
 *
 * 自动刷新：onDidSaveTextDocument 监听——保存的文档正是当前预览文档时重渲染。
 */

const vscode = require('vscode');
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

/** 渲染超时（毫秒） */
const PREVIEW_TIMEOUT_MS = 10000;

/** 引擎编译缓存目录名（位于系统临时目录下） */
const CACHE_DIR_NAME = 'zpte-vscode-preview-cache';

/** Webview 视图类型 */
const PREVIEW_VIEW_TYPE = 'zptePreview';

/** 预览目标语言（.zpte + 关联为 html 的 .htm 模板） */
const TARGET_LANGUAGES = new Set(['zpte', 'html']);

/** CSP：脚本一律禁用（script-src 'none'），默认全部拒绝，按需放行内联样式与远程图片 */
const CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: https:; style-src \'unsafe-inline\'; script-src \'none\'">';

/**
 * PHP 单引号字符串字面量转义（防路径中的引号/反斜杠破坏 PHP 字面量）
 * @param {string} value 原始值
 * @returns {string} PHP 单引号字面量
 */
function phpStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/**
 * 构造 php -r 渲染脚本：require 引擎 → Engine 实例（tplDir + 临时缓存目录）
 * → outString(name, vars)。路径经 $argv 之外的脚本体传入（execFile 数组参数，
 * 无 shell 注入面）；vars JSON 与模板名经 $argv[1]/$argv[2] 传入。
 * @param {string} enginePath 引擎 Template.php 绝对路径
 * @param {string} tplDir 模板根目录
 * @returns {string} php -r 脚本
 */
function buildPhpScript(enginePath, tplDir) {
  return [
    // 警告/弃用提示导向 stderr，保证 stdout 只有纯渲染输出
    "ini_set('display_errors', 'stderr');",
    '$cacheDir = rtrim(sys_get_temp_dir(), "/") . "/' + CACHE_DIR_NAME + '";',
    'if (!is_dir($cacheDir)) { @mkdir($cacheDir, 0777, true); }',
    'require ' + phpStringLiteral(enginePath) + ';',
    '$engine = new Zandy_Template_Engine(array(',
    "    'tplDir' => " + phpStringLiteral(tplDir) + ',',
    "    'cacheDir' => $cacheDir,",
    '));',
    '$vars = json_decode($argv[1], true);',
    'if (!is_array($vars)) { $vars = array(); }',
    'echo $engine->outString($argv[2], $vars);',
  ].join('\n');
}

/**
 * 渲染一份模板（纯函数：spawn php 子进程，不触碰 vscode API）
 *
 * 引擎 halt 退出码 255（消息在 stdout）；php 进程失败/超时/非零退出统一走
 * 错误分支，错误文本优先取 stderr，其次 stdout（halt 输出），再次 error.message。
 * @param {{phpPath:string,enginePath:string,tplDir:string,templateName:string,varsJson:string,timeoutMs?:number}} options 渲染参数
 * @returns {Promise<{ok:boolean,html?:string,error?:string}>} 渲染结果
 */
function renderTemplate(options) {
  const {
    phpPath,
    enginePath,
    tplDir,
    templateName,
    varsJson,
    timeoutMs = PREVIEW_TIMEOUT_MS,
  } = options;
  return new Promise((resolve) => {
    execFile(
      phpPath,
      ['-r', buildPhpScript(enginePath, tplDir), '--', varsJson, templateName],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const isTimeout = error.killed || error.signal === 'SIGTERM';
          const detail =
            String(stderr || '').trim() ||
            String(stdout || '').trim() ||
            String(error.message || '').trim() ||
            '未知错误';
          resolve({
            ok: false,
            error:
              (isTimeout ? `渲染超时（>${timeoutMs}ms）` : '渲染失败') +
              '：\n' +
              detail.split('\n').slice(0, 40).join('\n'),
          });
          return;
        }
        resolve({ ok: true, html: String(stdout) });
      }
    );
  });
}

/**
 * 模板名解析：文档路径相对 tplDir 的相对路径（正斜杠；tplDir 之外返回 null）
 * @param {string} fsPath 文档绝对路径
 * @param {string} tplDir 模板根目录
 * @returns {string|null} 模板名（如 `partials/header.htm`）
 */
function resolveTemplateName(fsPath, tplDir) {
  const rel = path.relative(path.resolve(tplDir), path.resolve(fsPath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * HTML 转义（错误面板展示引擎错误文本用）
 * @param {string} text 原始文本
 * @returns {string} 转义后的文本
 */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 构造预览 Webview HTML：渲染结果 + CSP（script-src 'none'）
 * @param {string} html 引擎渲染输出
 * @returns {string} Webview 文档
 */
function buildPreviewHtml(html) {
  return (
    '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n' +
    CSP_META +
    '\n<title>ZPTE 渲染预览</title>\n</head>\n<body>\n' +
    html +
    '\n</body>\n</html>'
  );
}

/**
 * 构造渲染失败错误面板（Webview 内展示，不弹系统错误）
 * @param {string} message 错误文本（会经 HTML 转义）
 * @returns {string} Webview 文档
 */
function buildErrorHtml(message) {
  return (
    '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n' +
    CSP_META +
    '\n<title>ZPTE 渲染预览——错误</title>\n</head>\n' +
    '<body style="font-family: sans-serif; margin: 16px;">\n' +
    '<div style="border: 1px solid #d84f4f; background: #fdecec; color: #8a1f1f;' +
    ' padding: 12px 16px; border-radius: 6px;">\n' +
    '<h2 style="margin: 0 0 8px 0; font-size: 15px;">渲染失败</h2>\n' +
    '<pre style="white-space: pre-wrap; word-break: break-all; margin: 0;' +
    ' font-size: 13px; line-height: 1.5;">' +
    escapeHtml(message) +
    '</pre>\n</div>\n</body>\n</html>'
  );
}

/**
 * 渲染预览控制器：命令注册 + Webview 面板生命周期 + 保存自动刷新
 */
class ZptePreviewController {
  constructor() {
    /** @type {vscode.WebviewPanel|null} 预览面板（复用，Beside 打开） */
    this._panel = null;
    /** @type {string|null} 当前预览文档的 uri 串 */
    this._previewedUri = null;
    /** @type {number} 渲染序号（迟到的渲染结果丢弃） */
    this._renderSeq = 0;
  }

  /**
   * 注册命令与事件订阅
   * @param {vscode.ExtensionContext} context 扩展上下文
   * @returns {void}
   */
  register(context) {
    context.subscriptions.push(
      vscode.commands.registerCommand('zpte.preview', () => this.preview()),
      vscode.workspace.onDidSaveTextDocument((document) => {
        // 自动刷新：保存的正是当前预览文档时重渲染
        if (this._previewedUri && document.uri.toString() === this._previewedUri) {
          this.render();
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        // 预览文档关闭：收回面板
        if (this._previewedUri && document.uri.toString() === this._previewedUri) {
          this.closePanel();
        }
      })
    );
  }

  /**
   * 命令入口：校验活动文档与配置，打开面板并发起渲染
   * @returns {Promise<void>}
   */
  async preview() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage('渲染预览需要先打开一个模板文档。');
      return;
    }
    const document = editor.document;
    if (!TARGET_LANGUAGES.has(document.languageId) || document.uri.scheme !== 'file') {
      vscode.window.showInformationMessage(
        '渲染预览仅支持 zpte / html 语言的磁盘文档（模板文件请关联为 zpte 语言或使用 .htm）。'
      );
      return;
    }
    if (document.isDirty) {
      await document.save(); // 引擎按磁盘内容渲染：先保存
    }
    const config = vscode.workspace.getConfiguration('zpte');
    const tplDir = String(config.get('tplDir') || '').trim();
    if (!tplDir) {
      vscode.window
        .showInformationMessage(
          '渲染预览需要先配置 zpte.tplDir（模板根目录，绝对路径）——定义跳转也使用该配置。',
          '打开设置'
        )
        .then((choice) => {
          if (choice === '打开设置') {
            vscode.commands.executeCommand('workbench.action.openSettings', 'zpte.tplDir');
          }
        });
      return;
    }
    const enginePath = String(config.get('enginePath') || '').trim();
    if (!enginePath) {
      vscode.window
        .showInformationMessage(
          '渲染预览需要先配置 zpte.enginePath（引擎 Template.php 绝对路径）。',
          '打开设置'
        )
        .then((choice) => {
          if (choice === '打开设置') {
            vscode.commands.executeCommand('workbench.action.openSettings', 'zpte.enginePath');
          }
        });
      return;
    }
    this._previewedUri = document.uri.toString();
    this.ensurePanel();
    await this.render();
  }

  /**
   * 确保 Webview 面板存在（复用已有面板并置前）
   * @returns {void}
   */
  ensurePanel() {
    if (this._panel) {
      this._panel.reveal(vscode.ViewColumn.Beside);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      PREVIEW_VIEW_TYPE,
      'ZPTE 渲染预览',
      vscode.ViewColumn.Beside,
      {
        // 沙箱：禁用一切脚本，不放行任何本地资源目录
        enableScripts: false,
        localResourceRoots: [],
      }
    );
    panel.onDidDispose(() => {
      if (this._panel === panel) {
        this._panel = null;
        this._previewedUri = null;
        this._renderSeq += 1; // 面板已关：迟到的渲染结果作废
      }
    });
    this._panel = panel;
  }

  /**
   * 执行渲染并写回面板（配置问题/失败均落在 Webview 错误面板内）
   * @returns {Promise<void>}
   */
  async render() {
    const panel = this._panel;
    const uri = this._previewedUri;
    if (!panel || !uri) {
      return;
    }
    const config = vscode.workspace.getConfiguration('zpte');
    const phpPath = String(config.get('phpPath') || 'php');
    const enginePath = String(config.get('enginePath') || '').trim();
    const tplDir = String(config.get('tplDir') || '').trim();

    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
    const templateName = resolveTemplateName(document.uri.fsPath, tplDir);
    if (!templateName) {
      panel.html = buildErrorHtml(
        `当前文档不在模板根目录（zpte.tplDir）内，无法确定模板名。\n\n文档：${document.uri.fsPath}\nzpte.tplDir：${tplDir}`
      );
      return;
    }
    panel.title = `ZPTE 预览：${templateName}`;

    // previewVars：JSON 对象字符串（预览时注入的模板变量）
    const varsRaw = String(config.get('previewVars') || '{}').trim() || '{}';
    try {
      const parsed = JSON.parse(varsRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('须为 JSON 对象（如 {"name":"ZPTE"}）');
      }
    } catch (parseError) {
      panel.html = buildErrorHtml(
        `zpte.previewVars 不是合法的 JSON 对象（${parseError.message}）：\n${varsRaw}`
      );
      return;
    }

    // 渲染序号：面板切换文档/重复触发时，迟到的结果静默丢弃
    const seq = this._renderSeq + 1;
    this._renderSeq = seq;
    const result = await renderTemplate({ phpPath, enginePath, tplDir, templateName, varsJson: varsRaw });
    if (!this._panel || this._panel !== panel || seq !== this._renderSeq) {
      return;
    }
    panel.html = result.ok ? buildPreviewHtml(result.html) : buildErrorHtml(result.error);
  }

  /**
   * 收回面板（预览文档关闭时调用）
   * @returns {void}
   */
  closePanel() {
    if (this._panel) {
      this._panel.dispose();
      this._panel = null;
      this._previewedUri = null;
    }
  }
}

module.exports = {
  ZptePreviewController,
  buildPhpScript,
  renderTemplate,
  buildPreviewHtml,
  buildErrorHtml,
  resolveTemplateName,
  escapeHtml,
  PREVIEW_TIMEOUT_MS,
  CACHE_DIR_NAME,
  TARGET_LANGUAGES,
};
