#!/usr/bin/env node
/**
 * LSP 交互冒烟脚本（0.5.0 新增，永久保留）
 *
 * 端到端验证「扩展消费的语义后端」：直接 spawn 打包工件
 * `php server/bin/zpte-lsp`（与 providers/language-client.js 同一拉起方式），
 * 用 Node 手写 Content-Length 帧编解码走真实 JSON-RPC：
 *
 *   initialize（共享契约 initializationOptions：zpte.tplDir/enginePath/delimiters）
 *     → 能力断言（completion/hover/definition/documentSymbol/foldingRange/
 *       textDocumentSync openClose+增量）
 *   → initialized → didOpen（push 诊断：合法文档空诊断 + 结构错误文档
 *     ZTE 诊断）→ completion / hover / definition / documentSymbol /
 *     foldingRange → semanticTokens（0.2.0 并行开发：server 未声明能力时
 *     跳过并注明，契约消费端由 vscode-languageclient dynamicRegistration
 *     自动生效）→ 未知方法 -32601 → shutdown → exit 退出码 0。
 *
 * 说明：扩展 UI 层（Webview/编辑器集成）无法在本机无头环境自动化——
 * 本脚本覆盖 LSP 协议全链路（server 独立可测）；UI 集成由
 * vscode-languageclient 官方包保证（业界标准实现，不经手写胶水）。
 *
 * 用法：node scripts/smoke-lsp.mjs [server仓库或工件目录]
 * 退出码：0 = 全部通过；1 = 存在断言失败；2 = 环境错误
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(HERE, '..');

/* ---------------- 断言基建 ---------------- */

let passed = 0;
const failures = [];
let skippedNotes = [];

/**
 * 断言条件成立（失败记入清单，不打断后续用例）
 * @param {boolean} condition 断言条件
 * @param {string} message 中文用例说明
 */
function assert(condition, message) {
  if (condition) {
    passed += 1;
  } else {
    failures.push(message);
  }
}

/**
 * 记录一条「已跳过」说明（不算失败，报告中如实呈现）
 * @param {string} message 中文说明
 */
function skip(message) {
  skippedNotes.push(message);
}

/**
 * 环境错误：立即退出（退出码 2）
 * @param {string} message 中文错误说明
 */
function fatal(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

/* ---------------- 最小 LSP stdIO 客户端（Content-Length 帧编解码） ---------------- */

class LspClient {
  /**
   * @param {string} command 可执行文件
   * @param {string[]} args 参数
   */
  constructor(command, args) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    /** @type {Map<number, {resolve:Function,reject:Function,timer:NodeJS.Timeout}>} */
    this.pending = new Map();
    /** @type {Array<{method:string,params:object}>} 已到达的通知（供谓词检索） */
    this.notifications = [];
    /** @type {Array<{method:string,predicate:Function,resolve:Function,timer:NodeJS.Timeout}>} 等待中的通知谓词 */
    this.waiters = [];
    /** @type {string} 服务端 STDERR 日志（stdout 只走协议帧） */
    this.stderrText = '';
    /** @type {number|null} 进程退出码 */
    this.exitCode = null;

    this.child.stdout.on('data', (chunk) => this.onData(chunk));
    this.child.stderr.on('data', (chunk) => {
      this.stderrText += chunk.toString('utf8');
    });
    this.child.on('exit', (code) => {
      this.exitCode = code;
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('服务进程已退出'));
      }
      this.pending.clear();
    });
  }

  /**
   * 累积缓冲并逐帧提取（Content-Length: N\r\n\r\n + JSON body）
   * @param {Buffer} chunk 本次到达字节
   * @returns {void}
   */
  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        return;
      }
      const header = this.buffer.slice(0, headerEnd).toString('utf8');
      let length = 0;
      for (const line of header.split('\r\n')) {
        const idx = line.indexOf(':');
        if (idx !== -1 && line.slice(0, idx).trim().toLowerCase() === 'content-length') {
          length = Number.parseInt(line.slice(idx + 1).trim(), 10);
        }
      }
      if (!Number.isFinite(length) || length <= 0) {
        fatal(`收到非法帧头（缺少有效 Content-Length）：${JSON.stringify(header)}`);
      }
      const bodyStart = headerEnd + 4;
      if (this.buffer.length - bodyStart < length) {
        return; // 帧体未到齐
      }
      const body = this.buffer.slice(bodyStart, bodyStart + length).toString('utf8');
      this.buffer = this.buffer.slice(bodyStart + length);
      this.dispatch(JSON.parse(body));
    }
  }

  /**
   * 消息分发：请求响应 → pending；通知 → 列表 + 谓词唤醒
   * @param {object} message 解码后的 JSON-RPC 消息
   * @returns {void}
   */
  dispatch(message) {
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const entry = this.pending.get(message.id);
      if (entry) {
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          entry.reject(Object.assign(new Error(message.error.message || '服务端错误'), { code: message.error.code }));
        } else {
          entry.resolve(message.result);
        }
      }
      return;
    }
    if (message.method) {
      this.notifications.push({ method: message.method, params: message.params });
      this.waiters = this.waiters.filter((waiter) => {
        if (waiter.method !== message.method || !waiter.predicate(message.params)) {
          return true;
        }
        clearTimeout(waiter.timer);
        waiter.resolve(message.params);
        return false;
      });
    }
  }

  /**
   * 发送原始 JSON-RPC 消息
   * @param {object} message 消息体
   * @returns {void}
   */
  send(message) {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.child.stdin.write(body);
  }

  /**
   * 发送请求并等待响应（超时拒绝）
   * @param {string} method 方法名
   * @param {object|undefined} params 参数
   * @param {number} timeoutMs 超时毫秒
   * @returns {Promise<object>} 响应 result（error 时 reject 带 code 属性）
   */
  request(method, params, timeoutMs = 10000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`请求超时（>${timeoutMs}ms）：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params: params || {} });
    });
  }

  /**
   * 发送通知（不等待）
   * @param {string} method 方法名
   * @param {object|undefined} params 参数
   * @returns {void}
   */
  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params: params || {} });
  }

  /**
   * 等待满足谓词的通知到达（先查已到达列表，否则挂起谓词等待）
   * @param {string} method 方法名
   * @param {(params:object)=>boolean} predicate 谓词
   * @param {number} timeoutMs 超时毫秒
   * @returns {Promise<object>} 通知 params
   */
  waitForNotification(method, predicate, timeoutMs = 10000) {
    const hit = this.notifications.find((item) => item.method === method && predicate(item.params));
    if (hit) {
      return Promise.resolve(hit.params);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item !== waiter);
        reject(new Error(`等待通知超时（>${timeoutMs}ms）：${method}`));
      }, timeoutMs);
      const waiter = { method, predicate, resolve, timer };
      this.waiters.push(waiter);
    });
  }

  /**
   * 结束会话：shutdown → exit → 等待进程退出
   * @returns {Promise<number>} 进程退出码
   */
  async shutdownAndExit() {
    await this.request('shutdown', undefined, 5000);
    this.notify('exit');
    for (let i = 0; i < 100 && this.exitCode === null; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.child.kill();
    return this.exitCode;
  }
}

/* ---------------- 服务定位与用例准备 ---------------- */

/**
 * 定位 server 入口：优先参数（server 仓库或工件目录），其次打包工件 server/
 * @returns {string} bin/zpte-lsp 绝对路径
 */
function resolveServerEntry() {
  const candidates = [];
  if (process.argv[2]) {
    candidates.push(path.resolve(process.argv[2]));
  } else if (process.env.ZPTE_SERVER_DIR) {
    candidates.push(path.resolve(process.env.ZPTE_SERVER_DIR));
  } else {
    candidates.push(path.join(EXT_ROOT, 'server')); // 打包工件（与扩展分发一致）
    candidates.push(path.resolve(EXT_ROOT, '..', 'zpte-language-server')); // 源仓库兜底
  }
  for (const dir of candidates) {
    const entry = path.join(dir, 'bin', 'zpte-lsp');
    if (fs.existsSync(entry)) {
      return entry;
    }
  }
  fatal(
    `找不到 server 入口 bin/zpte-lsp。已尝试：${candidates.join('、')}\n  请先运行 npm run build-server 生成打包工件。`
  );
}

/**
 * 定位引擎仓库（initializationOptions.zpte.enginePath 用，与 server 仓库同名规则）
 * @returns {string} Template.php 绝对路径
 */
function resolveEnginePath() {
  const candidates = [];
  if (process.env.ZPTE_ENGINE_DIR) {
    candidates.push(path.resolve(process.env.ZPTE_ENGINE_DIR));
  } else {
    candidates.push(path.resolve(EXT_ROOT, '..', 'php-template-engine'));
    candidates.push(path.resolve(EXT_ROOT, 'php-template-engine'));
  }
  for (const dir of candidates) {
    const engine = path.join(dir, 'Template.php');
    if (fs.existsSync(engine)) {
      return engine;
    }
  }
  fatal(`找不到引擎 Template.php。已尝试：${candidates.join('、')}`);
}

/* ---------------- 冒烟主流程 ---------------- */

async function main() {
  try {
    execFileSync('php', ['-v'], { stdio: 'pipe' });
  } catch (error) {
    fatal('PATH 中找不到可用的 php 可执行文件，无法进行 LSP 冒烟。');
  }

  const entry = resolveServerEntry();
  const enginePath = resolveEnginePath();

  // 临时模板目录（definition 用例的真实目标 + 用完即删）
  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zpte-smoke-lsp-'));
  fs.writeFileSync(path.join(tplDir, 'nav.htm'), '<nav>导航</nav>');

  // 主文档：if 块（悬停/大纲/折叠）+ template 包含（定义跳转）+ 模板注释
  const mainText = [
    '<!--{if $x}-->',
    '<section><!--{template nav.htm}--></section>',
    '<!--{/if}-->',
    '<!--{* 注释 *}-->',
  ].join('\n');
  const mainUri = pathToFileURL(path.join(tplDir, 'main.htm')).toString();

  // 结构错误文档：未闭合 foreach → ZTE 诊断
  const brokenText = '<!--{foreach $rows as $r}-->\n<ul></ul>';
  const brokenUri = pathToFileURL(path.join(tplDir, 'broken.htm')).toString();

  // 补全文档：`<!--{` 触发指令补全
  const completionUri = pathToFileURL(path.join(tplDir, 'complete.htm')).toString();

  // 组件模板（embed / component 的 name="…" 定义跳转目标）
  fs.writeFileSync(path.join(tplDir, 'card.htm'), '<!--{props title="默认"}--><div>{$title}</div>');
  const embedText = [
    '<!--{embed name="card.htm"}-->',
    '  默认内容',
    '<!--{/embed}-->',
  ].join('\n');
  const embedUri = pathToFileURL(path.join(tplDir, 'embed.htm')).toString();

  const client = new LspClient('php', [entry]);
  try {
    // ① initialize：共享契约 initializationOptions + 能力断言
    const init = await client.request('initialize', {
      processId: process.pid,
      rootUri: null,
      capabilities: {},
      initializationOptions: {
        zpte: {
          tplDir,
          enginePath,
          delimiters: { logicLeft: '<!--{', logicRight: '}-->', varLeft: '{', varRight: '}' },
        },
      },
    });
    assert(init && init.serverInfo && init.serverInfo.name === 'zpte-language-server', 'initialize 应返回 serverInfo.name = zpte-language-server');
    const caps = (init && init.capabilities) || {};
    assert(caps.textDocumentSync && caps.textDocumentSync.openClose === true, '能力应声明 textDocumentSync.openClose');
    assert(caps.completionProvider && Array.isArray(caps.completionProvider.triggerCharacters), '能力应声明 completionProvider（含触发字符）');
    assert(caps.hoverProvider === true, '能力应声明 hoverProvider');
    assert(caps.definitionProvider === true, '能力应声明 definitionProvider');
    assert(caps.documentSymbolProvider === true, '能力应声明 documentSymbolProvider');
    assert(caps.foldingRangeProvider === true, '能力应声明 foldingRangeProvider');
    // semanticTokens：legend 由 server 下发（扩展零硬编码，消费走
    // dynamicRegistration）。0.2.0 实发 tokenTypes 为 directive/directiveClose/
    // output/filter/string/comment-literal——注意共享契约文案写的是
    // commentLiteral（camelCase），server 实现取 kebab-case comment-literal
    //（与扩展 TextMate 时代命名一致）；legend 归属 server，以实发为准。
    if (caps.semanticTokensProvider) {
      const legendTypes = caps.semanticTokensProvider.legend ? caps.semanticTokensProvider.legend.tokenTypes : [];
      assert(
        JSON.stringify(legendTypes) === JSON.stringify(['directive', 'directiveClose', 'output', 'filter', 'string', 'comment-literal', 'keyword']),
        'semanticTokens legend 应与 server 实发一致（directive/directiveClose/output/filter/string/comment-literal/keyword）'
      );
    } else {
      skip('server 未声明 semanticTokensProvider（低于 0.2.0）——契约消费端已就绪（vscode-languageclient dynamicRegistration），能力声明后自动生效');
    }
    client.notify('initialized', {});

    // ② didOpen 合法文档：push 诊断通道可达（合法 → 空诊断）
    client.notify('textDocument/didOpen', {
      textDocument: { uri: mainUri, languageId: 'zpte', version: 1, text: mainText },
    });
    const emptyDiag = await client.waitForNotification(
      'textDocument/publishDiagnostics',
      (params) => params.uri === mainUri
    );
    assert(Array.isArray(emptyDiag.diagnostics) && emptyDiag.diagnostics.length === 0, '合法文档应推送空诊断');

    // ③ didOpen 结构错误文档：ZTE 诊断（enginePath 经 initializationOptions 贯通）
    client.notify('textDocument/didOpen', {
      textDocument: { uri: brokenUri, languageId: 'zpte', version: 1, text: brokenText },
    });
    const brokenDiag = await client.waitForNotification(
      'textDocument/publishDiagnostics',
      (params) => params.uri === brokenUri && Array.isArray(params.diagnostics) && params.diagnostics.length > 0
    );
    const firstDiag = brokenDiag.diagnostics[0];
    const diagCode = String(firstDiag.code || '');
    assert(diagCode.startsWith('ZPTE'), '诊断应携带 ZPTE 规范错误码');
    assert(firstDiag.legacyCode === undefined || String(firstDiag.legacyCode).startsWith('ZTE'),
        'legacyCode（如随载荷下发）应为 ZTE 历史码');
    assert(firstDiag.range && firstDiag.range.start.line === 0, '诊断行号应映射到未闭合块所在行（0 基）');

    // ④ completion：`<!--{` 触发指令补全
    client.notify('textDocument/didOpen', {
      textDocument: { uri: completionUri, languageId: 'zpte', version: 1, text: '<!--{' },
    });
    const completion = await client.request('textDocument/completion', {
      textDocument: { uri: completionUri },
      position: { line: 0, character: 5 },
    });
    const completionItems = Array.isArray(completion) ? completion : completion && completion.items;
    assert(Array.isArray(completionItems) && completionItems.length > 0, 'completion 应返回非空补全列表');
    assert(
      completionItems.some((item) => String(item.label).indexOf('if') !== -1),
      '补全列表应包含指令 if'
    );

    // ⑤ hover：指令名悬停出文档
    const hover = await client.request('textDocument/hover', {
      textDocument: { uri: mainUri },
      position: { line: 0, character: 6 },
    });
    assert(hover && hover.contents && (hover.contents.value || typeof hover.contents === 'string'), 'hover 应返回非空 contents');

    // ⑥ definition：template 路径 → tplDir 下目标文件
    const defOffset = mainText.split('\n')[1].indexOf('nav.htm');
    const definition = await client.request('textDocument/definition', {
      textDocument: { uri: mainUri },
      position: { line: 1, character: defOffset + 2 },
    });
    const defLocation = Array.isArray(definition) ? definition[0] : definition;
    assert(
      defLocation && typeof defLocation.uri === 'string' && defLocation.uri.endsWith('/nav.htm'),
      'definition 应跳转到 tplDir/nav.htm'
    );

    // ⑥b definition：embed name="…" → tplDir 下目标文件（与 component / template 同权）
    client.notify('textDocument/didOpen', {
      textDocument: { uri: embedUri, languageId: 'zpte', version: 1, text: embedText },
    });
    const embedNameOffset = embedText.split('\n')[0].indexOf('card.htm');
    const embedDefinition = await client.request('textDocument/definition', {
      textDocument: { uri: embedUri },
      position: { line: 0, character: embedNameOffset + 2 },
    });
    const embedLoc = Array.isArray(embedDefinition) ? embedDefinition[0] : embedDefinition;
    assert(
      embedLoc && typeof embedLoc.uri === 'string' && embedLoc.uri.endsWith('/card.htm'),
      'embed name="…" 的 definition 应跳转到 tplDir/card.htm'
    );

    // ⑦ documentSymbol：块配对大纲
    const symbols = await client.request('textDocument/documentSymbol', {
      textDocument: { uri: mainUri },
    });
    assert(Array.isArray(symbols) && symbols.length > 0, 'documentSymbol 应返回非空大纲');

    // ⑧ foldingRange：块起止折叠
    const folding = await client.request('textDocument/foldingRange', {
      textDocument: { uri: mainUri },
    });
    assert(Array.isArray(folding) && folding.length > 0, 'foldingRange 应返回非空折叠区间');
    assert(
      folding.some((range) => range.startLine === 0),
      'foldingRange 应包含 if 块（第 0 行起）的折叠区间'
    );

    // ⑨ semanticTokens：server 能力声明后走断言，未声明按契约跳过（见 ①）
    if (caps.semanticTokensProvider) {
      const tokens = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: mainUri },
      });
      assert(tokens && Array.isArray(tokens.data) && tokens.data.length % 5 === 0, 'semanticTokens/full 应返回 5 元组 data 数组');
    } else {
      skip('semanticTokens/full 请求未发起（server 能力未声明，避免 -32601 噪声）');
    }

    // ⑩ 协议边界：未知方法 → -32601
    let unknownCode = null;
    try {
      await client.request('workspace/executeCommand', { command: 'nope' });
    } catch (error) {
      unknownCode = error.code;
    }
    assert(unknownCode === -32601, '未知方法应回错误码 -32601');

    // ⑪ shutdown → exit：优雅退出（退出码 0）
    const exitCode = await client.shutdownAndExit();
    assert(exitCode === 0, `shutdown+exit 后进程退出码应为 0（实际：${exitCode}）`);
    assert(client.stderrText.includes('zpte-language-server'), 'STDERR 应含服务日志（stdout 只走协议帧）');
  } finally {
    if (client.exitCode === null) {
      client.child.kill();
    }
    fs.rmSync(tplDir, { recursive: true, force: true });
  }

  console.log('ZPTE LSP 交互冒烟（真实 JSON-RPC × 打包工件 server/bin/zpte-lsp）');
  console.log(`  server 入口：${entry}`);
  console.log(`  用例通过：${passed} 项${skippedNotes.length ? `（跳过注明 ${skippedNotes.length} 项）` : ''}`);
  for (const note of skippedNotes) {
    console.log(`  · 跳过：${note}`);
  }
  console.log('');
  if (failures.length === 0) {
    console.log('✓ LSP 全链路（initialize/诊断/补全/悬停/跳转/大纲/折叠/协议边界/退出）全部通过。');
    process.exit(0);
  }
  console.log(`✗ ${failures.length} 项断言失败：`);
  for (const item of failures) {
    console.log(`  - ${item}`);
  }
  process.exit(1);
}

main().catch((error) => {
  fatal(`冒烟执行异常：${error.stack || error.message}`);
});
