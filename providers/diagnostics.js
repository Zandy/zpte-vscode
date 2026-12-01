'use strict';

/**
 * 模板结构诊断管线（E1，诊断集成）
 *
 * 数据源：引擎 Template.php 的静态方法 Zandy_Template::validateDetailed($template)
 * （v1.13.0+）。通过 spawn `php -r` 单文件调用（scripts/validate.php 是目录级
 * CLI，不适用于编辑器单文件场景），返回 JSON 数组，每项字段：
 *   { code: 'ZTE101', level: 'error', line: 3, message: '…', suggestion: '…', snippet: '…' }
 *   - code：ZTE100–ZTE107 错误码；line：1 基行号（提取失败为 0）；
 *     message：结构错误描述；suggestion：修复建议；snippet：出错行片段。
 *
 * 容错策略（静默降级，不弹错误轰炸）：
 *   - enginePath 未配置 / 文件不存在 / 文档非磁盘文件 → 本次跳过；
 *   - php 进程失败 / 超时（5 秒）/ 输出非合法 JSON → 仅在输出通道 zpte 记一条
 *     中文日志，保留上一次的诊断结果；
 *   - 文档关闭即清除对应诊断；同文档重复触发时先终止进行中的 php 进程。
 *
 * 注意：诊断走引擎自身的定界符常量（Template.php 顶部可预定义），与扩展的
 * zpte.delimiters.* 展示配置解耦——诊断结果始终反映引擎真实配置。
 */

const vscode = require('vscode');
const { execFile } = require('child_process');
const fs = require('fs');

/** 诊断超时（毫秒） */
const DIAGNOSTIC_TIMEOUT_MS = 5000;

/** 诊断目标语言（.zpte 文档 + 常见模板后缀所关联的 html） */
const TARGET_LANGUAGES = new Set(['zpte', 'html']);

/**
 * 构造 php -r 脚本：require 引擎后静态调用 validateDetailed，
 * 文件路径经 $argv[1] 传入（execFile 数组参数，无 shell 注入面）
 * @param {string} enginePath 引擎 Template.php 绝对路径
 * @returns {string} php -r 脚本
 */
function buildPhpScript(enginePath) {
  // 单引号字符串转义（防路径中的引号/反斜杠破坏 PHP 字面量）
  const safePath = enginePath.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return (
    "require '" + safePath + "'; " +
    'echo json_encode(Zandy_Template::validateDetailed(file_get_contents($argv[1])), ' +
    'JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);'
  );
}

/**
 * 诊断管线
 */
class ZpteDiagnosticPipeline {
  constructor() {
    /** @type {vscode.DiagnosticCollection} 诊断集合（source: zpte） */
    this._collection = vscode.languages.createDiagnosticCollection('zpte');
    /** @type {vscode.OutputChannel} 输出通道 zpte（容错日志） */
    this._channel = vscode.window.createOutputChannel('zpte');
    /** @type {Map<string, import('child_process').ChildProcess>} 进行中的 php 进程（按文档 uri 串） */
    this._running = new Map();
    /** @type {Map<string, number>} 各文档的运行序号（乱序结果丢弃依据） */
    this._runIds = new Map();
    /** @type {string|null} 上次告警的 enginePath（同一无效路径只告警一次） */
    this._lastWarnedEnginePath = null;
  }

  /**
   * 挂接事件与订阅
   * @param {vscode.ExtensionContext} context 扩展上下文
   * @returns {void}
   */
  register(context) {
    context.subscriptions.push(
      this._collection,
      this._channel,
      vscode.workspace.onDidOpenTextDocument((document) => this.schedule(document)),
      vscode.workspace.onDidSaveTextDocument((document) => this.schedule(document)),
      vscode.workspace.onDidCloseTextDocument((document) => this.clear(document)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('zpte.phpPath') || event.affectsConfiguration('zpte.enginePath')) {
          this.rescheduleAll();
        }
      })
    );
    // 激活前已打开的文档同样纳入诊断
    for (const document of vscode.workspace.textDocuments) {
      this.schedule(document);
    }
  }

  /**
   * 判断文档是否具备诊断条件（语言 / 磁盘文件 / enginePath 配置有效）
   * @param {vscode.TextDocument} document 文档
   * @returns {string|null} enginePath（有效时），否则 null
   */
  static resolveEnginePath(document) {
    if (!TARGET_LANGUAGES.has(document.languageId) || document.uri.scheme !== 'file') {
      return null;
    }
    const config = vscode.workspace.getConfiguration('zpte');
    const enginePath = String(config.get('enginePath') || '').trim();
    if (!enginePath) {
      return null;
    }
    return enginePath;
  }

  /**
   * 计划一次诊断（有效文档才发起 spawn）
   * @param {vscode.TextDocument} document 文档
   * @returns {void}
   */
  schedule(document) {
    const enginePath = ZpteDiagnosticPipeline.resolveEnginePath(document);
    if (!enginePath) {
      return;
    }
    if (!fs.existsSync(enginePath)) {
      if (this._lastWarnedEnginePath !== enginePath) {
        this._lastWarnedEnginePath = enginePath;
        this.log(`引擎文件不存在，诊断已跳过：${enginePath}`);
      }
      return;
    }
    this.run(document, enginePath);
  }

  /**
   * 执行 spawn 诊断并映射结果
   * @param {vscode.TextDocument} document 文档
   * @param {string} enginePath 引擎路径
   * @returns {void}
   */
  run(document, enginePath) {
    const uri = document.uri.toString();
    // 同文档重复触发：终止进行中的进程，避免结果乱序
    const previous = this._running.get(uri);
    if (previous) {
      previous.kill();
      this._running.delete(uri);
    }
    // 运行序号：被更新的运行（或文档关闭）触发的回调静默丢弃
    const runId = (this._runIds.get(uri) || 0) + 1;
    this._runIds.set(uri, runId);

    const config = vscode.workspace.getConfiguration('zpte');
    const phpPath = String(config.get('phpPath') || 'php');
    const filePath = document.uri.fsPath;

    const child = execFile(
      phpPath,
      ['-r', buildPhpScript(enginePath), '--', filePath],
      { timeout: DIAGNOSTIC_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        this._running.delete(uri);
        if (this._runIds.get(uri) !== runId) {
          return; // 已被更新的运行取代：静默丢弃
        }
        if (error) {
          const isTimeout = error.killed || error.signal === 'SIGTERM';
          this.log(
            isTimeout
              ? `诊断超时（>${DIAGNOSTIC_TIMEOUT_MS}ms），已跳过本次：${filePath}`
              : `php 进程失败（${error.message.split('\n')[0]}），已跳过本次：${filePath}`
          );
          return;
        }
        let items;
        try {
          items = JSON.parse(stdout);
        } catch (parseError) {
          this.log(`诊断输出不是合法 JSON（${parseError.message}），已跳过本次：${filePath}`);
          return;
        }
        if (!Array.isArray(items)) {
          this.log(`诊断输出结构异常（非数组），已跳过本次：${filePath}`);
          return;
        }
        this._collection.set(document.uri, this.mapDiagnostics(document, items));
      }
    );
    this._running.set(uri, child);
  }

  /**
   * 把 validateDetailed 结果映射为 VSCode 诊断
   * @param {vscode.TextDocument} document 文档
   * @param {Array<{code:string,level:string,line:number,message:string,suggestion:string,snippet:string}>} items 引擎诊断
   * @returns {vscode.Diagnostic[]} 诊断列表
   */
  mapDiagnostics(document, items) {
    const lineCount = document.lineCount;
    return items.map((item) => {
      // 引擎行号为 1 基；0（提取失败）与越界行统一夹取到有效范围
      const line = Math.min(Math.max((Number(item.line) || 1) - 1, 0), Math.max(lineCount - 1, 0));
      const range = document.lineAt(line).range;
      const diagnostic = new vscode.Diagnostic(
        range,
        item.suggestion ? `${item.message}\n建议：${item.suggestion}` : item.message,
        this.mapSeverity(item.level)
      );
      diagnostic.source = 'zpte';
      diagnostic.code = item.code;
      return diagnostic;
    });
  }

  /**
   * 诊断级别映射：error→Error、warning→Warning、其余→Information
   * @param {string} level 引擎级别
   * @returns {vscode.DiagnosticSeverity} VSCode 级别
   */
  mapSeverity(level) {
    if (level === 'error') {
      return vscode.DiagnosticSeverity.Error;
    }
    if (level === 'warning') {
      return vscode.DiagnosticSeverity.Warning;
    }
    return vscode.DiagnosticSeverity.Information;
  }

  /**
   * 文档关闭：清除诊断并终止进行中的进程
   * @param {vscode.TextDocument} document 文档
   * @returns {void}
   */
  clear(document) {
    this._collection.delete(document.uri);
    const uri = document.uri.toString();
    const child = this._running.get(uri);
    if (child) {
      child.kill();
      this._running.delete(uri);
    }
    this._runIds.set(uri, (this._runIds.get(uri) || 0) + 1); // 迟到的结果作废
  }

  /**
   * 配置变更：清空全部诊断后对已打开文档重新调度
   * @returns {void}
   */
  rescheduleAll() {
    this._collection.clear();
    for (const [uri, child] of this._running) {
      child.kill();
      this._runIds.set(uri, (this._runIds.get(uri) || 0) + 1); // 迟到的结果作废
    }
    this._running.clear();
    for (const document of vscode.workspace.textDocuments) {
      this.schedule(document);
    }
  }

  /**
   * 输出通道记录中文日志（带时间戳）
   * @param {string} message 日志内容
   * @returns {void}
   */
  log(message) {
    const timestamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    this._channel.appendLine(`[${timestamp}] ${message}`);
  }
}

module.exports = { ZpteDiagnosticPipeline, buildPhpScript, DIAGNOSTIC_TIMEOUT_MS };
