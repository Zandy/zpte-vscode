'use strict';

/**
 * 渲染预览（E6，Webview）
 *
 * 预览管线：当前文档（未保存时用编辑器脏内容）→ spawn php 子进程调引擎渲染 →
 * stdout 捕获 → Webview 展示 HTML + 诊断覆盖层。渲染核心为纯函数 renderTemplate
 * （不触碰 vscode API），冒烟脚本 scripts/smoke-e46.mjs 直接复用做端到端断言。
 *
 * 引擎调用（实例 API，v1.9+ 推荐形态）：
 *   $engine = new Zandy_Template_Engine(array('tplDir' => <zpte.tplDir>, 'cacheDir' => <临时目录>));
 *   echo $engine->outString($name, $vars);
 * 仅当 enginePath 的真实身份为同级 Template.php 时，才按插件文件存在性加载
 * plugins/builtin.php 与 plugins/component-defer.php（component/slot/embed/props/cache
 * 与非流式 defer 语义随预览生效）；改名引擎不自动加载同级插件。
 * outString() 为非流式完整字符串：裸 defer/append 由 component-defer 的
 * shutdown 钩子在主输出之后追加；defer="script" 默认禁用（tpl_defer_allow_script
 * 未开启，不输出回填脚本）；defer="event" 仅支持 stream() 端点，非流式明确 halt。
 * 模板名 = 文档路径相对 zpte.tplDir 的相对路径（正斜杠）；vars 来自
 * zpte.previewVars（JSON 字符串）。编译缓存放在系统临时目录
 * `zpte-vscode-preview-cache`（由 PHP 侧按需创建，不污染工作区）。
 *
 * 脏内容渲染（未保存的编辑器内容也参与预览）：
 *   content 非空时写入 tplDir 下的临时文件（.__zpte_preview_*.htm），渲染后
 *   finally 删除；每次脏渲染前先清理历史残留（进程被 kill 时 finally 不执行）。
 *   超大脏内容（>256KB，execFile 单参数上限内）自动改为保存后按磁盘渲染。
 *
 * 容错策略（不弹系统错误轰炸）：
 *   - tplDir / enginePath 未配置 → 信息提示（含「打开设置」动作）；
 *   - 文档不在 tplDir 内 / previewVars 非法 JSON → Webview 内错误面板；
 *   - 引擎 halt（退出码 255，消息在 stdout）/ php 进程失败 / 超时（10s）/
 *     stderr 输出 → Webview 内错误面板（错误文本经 HTML 转义）。
 *
 * 诊断覆盖层（zpte.preview.* 增强）：
 *   - 列出当前文档的全部诊断（LSP 结构诊断 + 引擎错误，vscode.languages.getDiagnostics）；
 *   - 点击条目 → 在编辑器中打开该文档并 reveal 到诊断起始位置（光标落位）；
 *   - 诊断变化时仅刷新覆盖层（不重新渲染）；渲染完成时随内容一起刷新。
 *
 * 热刷新（防抖）：
 *   - onDidChangeTextDocument（编辑未保存内容）→ zpte.preview.liveReloadDelay
 *     毫秒防抖后重渲染（默认 800ms，zpte.preview.liveReload 可关）；
 *   - 保存仍即时刷新（onDidSaveTextDocument）。
 *
 * Webview 安全：
 *   - enableScripts: true（诊断跳转/热刷新需要 postMessage）+ localResourceRoots: []；
 *   - CSP：default-src 'none'; img-src data: https:; style-src 'unsafe-inline';
 *     script-src 'nonce-<随机>'——只放行本次生成的引导脚本（nonce 随机、单次有效）；
 *   - 诊断 JSON 经 <script type="application/json"> 传递（不可执行），< 转义为 \u003c；
 *   - 渲染结果/错误文本/诊断消息全部经 HTML 转义后注入。
 *
 * 自动刷新：onDidSaveTextDocument 监听——保存的文档正是当前预览文档时重渲染。
 */

const vscode = require('vscode');
const { execFile } = require('child_process');
const crypto = require('crypto');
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

/** 脏内容临时文件前缀（位于 tplDir 根，渲染后即删） */
const DIRTY_PREFIX = '.__zpte_preview_';

/** 脏内容直传上限（字节）：execFile 单参数约 256KB，超过则落盘保存后按磁盘渲染 */
const DIRTY_INLINE_LIMIT = 262144;

/** 诊断消息展示上限（字符） */
const DIAG_MESSAGE_LIMIT = 500;

/** 诊断条目数上限（超大诊断列表截断） */
const DIAG_LIST_LIMIT = 50;

/**
 * PHP 单引号字符串字面量转义（防路径中的引号/反斜杠破坏 PHP 字面量）
 * @param {string} value 原始值
 * @returns {string} PHP 单引号字面量
 */
function phpStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/**
 * 构造 php -r 渲染脚本：require 引擎 → 标准文件身份守卫 + 按存在性 require 内置插件
 * （plugins/builtin.php 与 plugins/component-defer.php）→ Engine 实例
 * （tplDir + 临时缓存目录）→ outString(name, vars)。路径经 $argv 之外的
 * 脚本体传入（execFile 数组参数，无 shell 注入面）；vars JSON / 模板名 /
 * 可选脏内容经 $argv[1..3] 传入。脏内容非空时写 tplDir 临时文件渲染
 * （finally 删除；先清理历史残留）。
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
    // 仅标准 Template.php 身份加载内置插件：改名引擎可能已被插件以另一路径重复加载，
    // 或其同级根本没有插件预期的 ../Template.php；精简部署缺少 plugins/ 时仍静默跳过
    '$__zpte_preview_engine_is_canonical = realpath(dirname(' + phpStringLiteral(enginePath) + ') . DIRECTORY_SEPARATOR . "Template.php") === realpath(' + phpStringLiteral(enginePath) + ');',
    '$__zpte_preview_plugin_dir = dirname(' + phpStringLiteral(enginePath) + ') . DIRECTORY_SEPARATOR . "plugins";',
    'if ($__zpte_preview_engine_is_canonical && is_file($__zpte_preview_plugin_dir . DIRECTORY_SEPARATOR . "builtin.php")) { require_once $__zpte_preview_plugin_dir . DIRECTORY_SEPARATOR . "builtin.php"; }',
    'if ($__zpte_preview_engine_is_canonical && is_file($__zpte_preview_plugin_dir . DIRECTORY_SEPARATOR . "component-defer.php")) { require_once $__zpte_preview_plugin_dir . DIRECTORY_SEPARATOR . "component-defer.php"; }',
    '$engine = new Zandy_Template_Engine(array(',
    "    'tplDir' => " + phpStringLiteral(tplDir) + ',',
    "    'cacheDir' => $cacheDir,",
    '));',
    '$vars = json_decode($argv[1], true);',
    'if (!is_array($vars)) { $vars = array(); }',
    // 脏内容直传：写 tplDir 临时文件渲染，finally 必删；先清理上次残留
    '$_dirty = (isset($argv[3]) && $argv[3] !== \'\') ? $argv[3] : null;',
    'if ($_dirty !== null) {',
    '    foreach ((array) glob(' + phpStringLiteral(tplDir) + ' . "/' + DIRTY_PREFIX + '*.htm") as $_stale) { @unlink($_stale); }',
    '    $_tmp = ' + phpStringLiteral(tplDir) + ' . "/' + DIRTY_PREFIX + '" . uniqid("d") . ".htm";',
    '    if (@file_put_contents($_tmp, $_dirty) === false) {',
    '        fwrite(STDERR, "脏内容落盘失败（tplDir 不可写）：{$_tmp}");',
    '        exit(1);',
    '    }',
    '    try { echo $engine->outString(basename($_tmp), $vars); } finally { @unlink($_tmp); }',
    '} else {',
    '    echo $engine->outString($argv[2], $vars);',
    '}',
  ].join('\n');
}

/**
 * 渲染一份模板（纯函数：spawn php 子进程，不触碰 vscode API）
 *
 * 引擎 halt 退出码 255（消息在 stdout）；php 进程失败/超时/非零退出统一走
 * 错误分支，错误文本优先取 stderr，其次 stdout（halt 输出），再次 error.message。
 * @param {{phpPath:string,enginePath:string,tplDir:string,templateName:string,varsJson:string,timeoutMs?:number,content?:string}} options 渲染参数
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
    content = null,
  } = options;
  const argv = ['-r', buildPhpScript(enginePath, tplDir), '--', varsJson, templateName];
  if (content !== null && content !== '') {
    argv.push(content); // $argv[3]：脏内容（未保存的编辑器内容）
  }
  return new Promise((resolve) => {
    execFile(
      phpPath,
      argv,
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
 * 收集当前文档诊断（覆盖层数据）：{severity,code,message,line,character}（0 基坐标）
 * @param {vscode.Uri} uri 文档 uri
 * @returns {Array<{severity:number,code:string,message:string,line:number,character:number}>}
 */
function collectDiagnostics(uri) {
  const all = vscode.languages.getDiagnostics(uri);
  const out = [];
  for (const diag of all) {
    if (out.length >= DIAG_LIST_LIMIT) {
      break;
    }
    let message = String(diag.message || '');
    if (message.length > DIAG_MESSAGE_LIMIT) {
      message = message.slice(0, DIAG_MESSAGE_LIMIT) + '…';
    }
    out.push({
      severity: diag.severity,
      code: diag.code !== undefined ? String(diag.code) : '',
      message,
      line: diag.range.start.line,
      character: diag.range.start.character,
    });
  }
  return out;
}

/** 诊断严重度样式（0 Error / 1 Warning / 2 Info / 3 Hint） */
const SEVERITY_STYLES = {
  0: { label: '错误', color: '#f87171', border: '#dc2626' },
  1: { label: '警告', color: '#fbbf24', border: '#d97706' },
  2: { label: '提示', color: '#60a5fa', border: '#2563eb' },
  3: { label: 'Hint', color: '#94a3b8', border: '#64748b' },
};

/**
 * 诊断覆盖层样式（面板内联 <style> 之外的补丁样式统一在此）
 * @returns {string} CSS 文本
 */
function buildOverlayCss() {
  return [
    '#zpte-diag { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;',
    '  font-size: 12px; background: rgba(15, 17, 26, 0.92); color: #e2e8f0;',
    '  border-bottom: 1px solid rgba(148, 163, 184, 0.35); max-height: 40vh; overflow: auto; }',
    '#zpte-diag[hidden] { display: none; }',
    '#zpte-diag-head { padding: 6px 12px; color: #94a3b8; border-bottom: 1px solid rgba(148,163,184,0.2); }',
    '#zpte-diag-list { list-style: none; margin: 0; padding: 0; }',
    '#zpte-diag-list li { display: block; width: 100%; text-align: left; padding: 5px 12px 5px 9px;',
    '  border-left: 3px solid #64748b; background: transparent; color: #e2e8f0;',
    '  font: inherit; white-space: pre-wrap; word-break: break-all; cursor: pointer; border-top: 0; }',
    '#zpte-diag-list li:hover { background: rgba(148, 163, 184, 0.15); }',
    '#zpte-diag-list li .zline { color: #94a3b8; }',
    '#zpte-diag-hint { padding: 4px 12px 8px; color: #64748b; font-size: 11px; }',
  ].join('\n');
}

/**
 * 序列化诊断数据（JSON + < 转义，安全嵌入 <script type="application/json">）
 * @param {Array<{severity:number,code:string,message:string,line:number,character:number}>} diagnostics
 * @returns {string} 安全 JSON 文本
 */
function serializeDiagnostics(diagnostics) {
  return JSON.stringify(diagnostics || []).replace(/</g, '\\u003c');
}

/**
 * Webview 引导脚本（nonce 放行；postMessage 协议见类头注释）
 * @returns {string} JS 文本
 */
function buildOverlayScript() {
  return `
'use strict';
const vscode = acquireVsCodeApi();

/** 渲染诊断覆盖层（空列表隐藏面板） */
function renderDiag(items) {
  const panel = document.getElementById('zpte-diag');
  const list = document.getElementById('zpte-diag-list');
  const head = document.getElementById('zpte-diag-head');
  if (!panel || !list) { return; }
  items = Array.isArray(items) ? items : [];
  if (items.length === 0) { panel.hidden = true; list.innerHTML = ''; return; }
  let errors = 0; let warnings = 0;
  const frag = document.createDocumentFragment();
  for (const d of items) {
    const li = document.createElement('li');
    const sev = d.severity in SEVERITY_MAP ? d.severity : 2;
    li.style.borderLeftColor = SEVERITY_MAP[sev].border;
    li.dataset.line = String(d.line);
    li.dataset.character = String(d.character);
    const loc = document.createElement('span');
    loc.className = 'zline';
    loc.textContent = '[' + SEVERITY_MAP[sev].label + ' 第 ' + (d.line + 1) + ' 行:第 ' + (d.character + 1) + ' 列' + (d.code ? ' ' + d.code : '') + '] ';
    li.appendChild(loc);
    li.appendChild(document.createTextNode(d.message));
    if (sev === 0) { errors += 1; } else if (sev === 1) { warnings += 1; }
    frag.appendChild(li);
  }
  list.innerHTML = '';
  list.appendChild(frag);
  head.textContent = '诊断 ' + items.length + ' 条（错误 ' + errors + ' / 警告 ' + warnings + '）——点击条目跳转源码';
  panel.hidden = false;
}

/* 严重度查表（样式值由宿主注入为 JSON 常量） */
const SEVERITY_MAP = __SEVERITY_STYLES__;

/* 点击诊断 → 跳源码（事件委托） */
document.getElementById('zpte-diag-list').addEventListener('click', function (e) {
  const li = e.target.closest('li[data-line]');
  if (!li) { return; }
  vscode.postMessage({ type: 'openDiagnostic', line: parseInt(li.dataset.line, 10), character: parseInt(li.dataset.character, 10) });
});

/* 宿主消息：update = 换内容（保滚动位置）+ 刷覆盖层；diagnostics = 只刷覆盖层 */
window.addEventListener('message', function (ev) {
  const m = ev.data || {};
  if (m.type === 'update') {
    const content = document.getElementById('zpte-content');
    const scrollTop = window.pageYOffset || document.documentElement.scrollTop || 0;
    content.innerHTML = m.html;
    renderDiag(m.diagnostics);
    window.scrollTo(0, scrollTop);
  } else if (m.type === 'diagnostics') {
    renderDiag(m.diagnostics);
  }
});

/* 初始覆盖层（数据在 <script type="application/json"> 里，不可执行） */
(function () {
  const dataNode = document.getElementById('zpte-diag-data');
  if (dataNode) {
    try { renderDiag(JSON.parse(dataNode.textContent)); } catch (e) { /* 数据异常时忽略 */ }
  }
})();
`.replace('__SEVERITY_STYLES__', JSON.stringify(SEVERITY_STYLES));
}

/**
 * 构造预览 Webview HTML：诊断覆盖层 + 渲染结果 + CSP（script-src 'nonce-…'）
 * @param {string} html 引擎渲染输出
 * @param {Array<{severity:number,code:string,message:string,line:number,character:number}>} diagnostics 当前文档诊断
 * @returns {string} Webview 文档
 */
function buildPreviewHtml(html, diagnostics) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const csp =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    "img-src data: https:; style-src 'unsafe-inline'; script-src 'nonce-" +
    nonce +
    '\'>';
  return (
    '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n' +
    csp +
    '\n<title>ZPTE 渲染预览</title>\n<style>\n' +
    buildOverlayCss() +
    '\n</style>\n</head>\n<body>\n' +
    '<div id="zpte-diag" hidden>\n<div id="zpte-diag-head"></div>\n<ul id="zpte-diag-list"></ul>\n' +
    '<div id="zpte-diag-hint">覆盖层列出该文档的全部诊断；渲染内容随时可滚动。</div>\n</div>\n' +
    '<div id="zpte-content">\n' +
    html +
    '\n</div>\n' +
    '<script type="application/json" id="zpte-diag-data">' +
    serializeDiagnostics(diagnostics) +
    '</script>\n' +
    '<script nonce="' +
    nonce +
    '">\n' +
    buildOverlayScript() +
    '\n</script>\n</body>\n</html>'
  );
}

/**
 * 构造渲染失败错误面板（Webview 内展示，不弹系统错误；诊断覆盖层同样可用）
 * @param {string} message 错误文本（会经 HTML 转义）
 * @param {Array<{severity:number,code:string,message:string,line:number,character:number}>} diagnostics 当前文档诊断
 * @returns {string} Webview 文档
 */
function buildErrorHtml(message, diagnostics) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const csp =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    "img-src data: https:; style-src 'unsafe-inline'; script-src 'nonce-" +
    nonce +
    '\'>';
  return (
    '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n' +
    csp +
    '\n<title>ZPTE 渲染预览——错误</title>\n<style>\n' +
    buildOverlayCss() +
    '\n' +
    '.zerrbox { border: 1px solid #d84f4f; background: #fdecec; color: #8a1f1f;' +
    ' padding: 12px 16px; border-radius: 6px; margin: 16px; font-family: sans-serif; }\n' +
    '.zerrbox h2 { margin: 0 0 8px 0; font-size: 15px; }\n' +
    '.zerrbox pre { white-space: pre-wrap; word-break: break-all; margin: 0; font-size: 13px; line-height: 1.5; }\n' +
    '</style>\n</head>\n<body>\n' +
    '<div id="zpte-diag" hidden>\n<div id="zpte-diag-head"></div>\n<ul id="zpte-diag-list"></ul>\n' +
    '<div id="zpte-diag-hint">覆盖层列出该文档的全部诊断；点击条目跳转源码。</div>\n</div>\n' +
    '<div id="zpte-content">\n' +
    '<div class="zerrbox"><h2>渲染失败</h2><pre>' +
    escapeHtml(message) +
    '</pre></div>\n</div>\n' +
    '<script type="application/json" id="zpte-diag-data">' +
    serializeDiagnostics(diagnostics) +
    '</script>\n' +
    '<script nonce="' +
    nonce +
    '">\n' +
    buildOverlayScript() +
    '\n</script>\n</body>\n</html>'
  );
}

/**
 * 渲染预览控制器：命令注册 + Webview 面板生命周期 + 保存/编辑（防抖）自动刷新 +
 * 诊断覆盖层（点击跳源码）
 */
class ZptePreviewController {
  constructor() {
    /** @type {vscode.WebviewPanel|null} 预览面板（复用，Beside 打开） */
    this._panel = null;
    /** @type {string|null} 当前预览文档的 uri 串 */
    this._previewedUri = null;
    /** @type {string|null} 最近一次完成整页 HTML 写入的文档 uri（同文档续走 postMessage 增量） */
    this._lastRenderedUri = null;
    /** @type {number} 渲染序号（迟到的渲染结果丢弃） */
    this._renderSeq = 0;
    /** @type {NodeJS.Timeout|null} 热刷新防抖计时器 */
    this._debounceTimer = null;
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
        // 自动刷新：保存的正是当前预览文档时重渲染（保存事件不走防抖）
        if (this._previewedUri && document.uri.toString() === this._previewedUri) {
          this.render();
        }
      }),
      // 热刷新：编辑未保存内容 → 防抖重渲染（zpte.preview.liveReload 门控）
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (!this._previewedUri || event.document.uri.toString() !== this._previewedUri) {
          return;
        }
        if (!event.contentChanges || event.contentChanges.length === 0) {
          return;
        }
        this.scheduleLiveReload();
      }),
      // 诊断变化：只刷新覆盖层（诊断来自 LSP 推送，不必重渲染）
      vscode.languages.onDidChangeDiagnostics((event) => {
        if (
          !this._panel ||
          !this._previewedUri ||
          this._lastRenderedUri !== this._previewedUri
        ) {
          return;
        }
        const match = event.uris.some((uri) => uri.toString() === this._previewedUri);
        if (!match) {
          return;
        }
        this.postDiagnostics();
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
   * 热刷新防抖：读取 zpte.preview.liveReload / liveReloadDelay 配置
   * @returns {void}
   */
  scheduleLiveReload() {
    const config = vscode.workspace.getConfiguration('zpte');
    const live = config.get('preview.liveReload', true);
    if (!live) {
      return;
    }
    let delay = Number(config.get('preview.liveReloadDelay', 800));
    if (!Number.isFinite(delay) || delay < 200) {
      delay = 200;
    }
    if (delay > 5000) {
      delay = 5000;
    }
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
    }
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      this.render();
    }, delay);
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
        // 脚本放行（诊断跳转/热刷新 postMessage）+ nonce CSP；仍不放行本地资源目录
        enableScripts: true,
        localResourceRoots: [],
      }
    );
    panel.onDidDispose(() => {
      if (this._panel === panel) {
        this._panel = null;
        this._previewedUri = null;
        this._lastRenderedUri = null;
        this._renderSeq += 1; // 面板已关：迟到的渲染结果作废
      }
      if (this._debounceTimer) {
        clearTimeout(this._debounceTimer);
        this._debounceTimer = null;
      }
    });
    panel.webview.onDidReceiveMessage((message) => {
      if (!message || message.type !== 'openDiagnostic') {
        return;
      }
      this.revealDiagnostic(
        this._previewedUri || '',
        Number(message.line) || 0,
        Number(message.character) || 0
      );
    });
    this._panel = panel;
  }

  /**
   * 执行渲染并写回面板（配置问题/失败均落在 Webview 错误面板内）
   *
   * 同文档的后续渲染走 postMessage 增量（保留 Webview 滚动位置）；
   * 文档切换 / 首次渲染走整页 panel.html（引导脚本随页重建）。
   * 脏文档（未保存）经 $argv[3] 直传引擎临时渲染，不触碰磁盘原文件。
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
      this.writePage(panel, uri, buildErrorHtml(
        `当前文档不在模板根目录（zpte.tplDir）内，无法确定模板名。\n\n文档：${document.uri.fsPath}\nzpte.tplDir：${tplDir}`,
        collectDiagnostics(document.uri)
      ));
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
      this.writePage(panel, uri, buildErrorHtml(
        `zpte.previewVars 不是合法的 JSON 对象（${parseError.message}）：\n${varsRaw}`,
        collectDiagnostics(document.uri)
      ));
      return;
    }

    // 脏内容：编辑器未保存内容直传渲染；超大内容改为保存后按磁盘渲染
    let content = null;
    if (document.isDirty) {
      if (document.getText().length <= DIRTY_INLINE_LIMIT) {
        content = document.getText();
      } else {
        await document.save();
      }
    }

    // 渲染序号：面板切换文档/重复触发时，迟到的结果静默丢弃
    const seq = this._renderSeq + 1;
    this._renderSeq = seq;
    const result = await renderTemplate({
      phpPath,
      enginePath,
      tplDir,
      templateName,
      varsJson: varsRaw,
      content,
    });
    if (!this._panel || this._panel !== panel || seq !== this._renderSeq) {
      return;
    }
    const diagnostics = collectDiagnostics(document.uri);
    if (result.ok) {
      this.writePage(panel, uri, buildPreviewHtml(result.html, diagnostics));
    } else {
      this.writePage(panel, uri, buildErrorHtml(result.error, diagnostics));
    }
  }

  /**
   * 写入渲染结果：同文档续走 postMessage 增量（保滚动），否则整页 HTML
   * @param {vscode.WebviewPanel} panel 预览面板
   * @param {string} uri 预览文档 uri 串
   * @param {string} pageHtml 整页 HTML
   * @returns {void}
   */
  writePage(panel, uri, pageHtml) {
    if (this._lastRenderedUri === uri) {
      // 增量：抽出 #zpte-content 内层 + 诊断（页面引导脚本保持存活）
      const contentMatch = pageHtml.match(
        /<div id="zpte-content">\n([\s\S]*)\n<\/div>\n<script type="application\/json" id="zpte-diag-data">([\s\S]*?)<\/script>/
      );
      if (contentMatch) {
        let diagnostics = [];
        try {
          diagnostics = JSON.parse(contentMatch[2].replace(/\\u003c/g, '<'));
        } catch (e) {
          diagnostics = [];
        }
        void panel.webview.postMessage({
          type: 'update',
          html: contentMatch[1],
          diagnostics,
        });
        return;
      }
    }
    // 整页（首次/切文档/增量抽取失败兜底）
    panel.html = pageHtml;
    this._lastRenderedUri = uri;
  }

  /**
   * 仅刷新诊断覆盖层（诊断推送事件路径）
   * @returns {void}
   */
  postDiagnostics() {
    if (!this._panel || !this._previewedUri) {
      return;
    }
    const diagnostics = collectDiagnostics(vscode.Uri.parse(this._previewedUri));
    void this._panel.webview.postMessage({ type: 'diagnostics', diagnostics });
  }

  /**
   * 点击诊断 → 编辑器打开并 reveal 到起始位置（光标落位）
   * @param {string} uriStr 文档 uri 串
   * @param {number} line 行（0 基）
   * @param {number} character 列（0 基）
   * @returns {Promise<void>}
   */
  async revealDiagnostic(uriStr, line, character) {
    if (!uriStr) {
      return;
    }
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(uriStr));
      const editor = await vscode.window.showTextDocument(doc, { preview: true });
      const pos = new vscode.Position(line, character);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(
        new vscode.Range(pos, pos),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport
      );
    } catch (e) {
      // 文档可能已删除/关闭：静默（诊断点击不弹错误）
    }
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
      this._lastRenderedUri = null;
    }
  }
}

module.exports = {
  ZptePreviewController,
  buildPhpScript,
  renderTemplate,
  buildPreviewHtml,
  buildErrorHtml,
  buildOverlayScript,
  buildOverlayCss,
  serializeDiagnostics,
  collectDiagnostics,
  resolveTemplateName,
  escapeHtml,
  PREVIEW_TIMEOUT_MS,
  CACHE_DIR_NAME,
  DIRTY_PREFIX,
  DIRTY_INLINE_LIMIT,
  DIAG_MESSAGE_LIMIT,
  DIAG_LIST_LIMIT,
  TARGET_LANGUAGES,
};
