#!/usr/bin/env node
/**
 * E6 渲染预览冒烟脚本（0.4.0 新增；0.5.0 起仅覆盖预览——语义能力已迁 LSP）
 *
 * 端到端验证渲染预览管线（providers/preview.js）：vscode 桩 + 真实引擎
 * php 进程，直接调用暴露的纯函数断言：
 *   - 正常渲染输出（变量注入 + template 子目录包含链，走真实 spawn）；
 *   - 引擎 halt（结构错误）/ 模板不存在 / 引擎路径不存在 → 错误分支；
 *   - resolveTemplateName / buildPreviewHtml（CSP script-src 'none'）/
 *     buildErrorHtml（HTML 转义）行为。
 *
 * 迁移说明（0.5.0）：E4 定义跳转断言已随语义能力迁至 zpte-language-server，
 * 由 scripts/smoke-lsp.mjs（真实 JSON-RPC initialize/didOpen/definition …
 * 端到端）覆盖，本脚本不再重复。
 *
 * 用法：node scripts/smoke-e46.mjs（引擎定位规则与 server 仓库一致，
 * 可用 ZPTE_ENGINE_DIR 或首个参数显式指定）
 * 退出码：0 = 全部通过；1 = 存在断言失败；2 = 环境错误
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

/* ---------------- vscode 桩注入：require('vscode') → scripts/vscode-stub.cjs ---------------- */

const stubPath = path.join(HERE, 'vscode-stub.cjs');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'vscode') {
    return stubPath;
  }
  return originalResolve.call(Module, request, ...rest);
};

/* ---------------- 断言基建 ---------------- */

let passed = 0;
const failures = [];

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
 * 环境错误：立即退出（退出码 2）
 * @param {string} message 中文错误说明
 */
function fatal(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

/* ---------------- 引擎定位（与 server 仓库同名规则） ---------------- */

function resolveEngineDir() {
  const candidates = [];
  if (process.argv[2]) {
    candidates.push(process.argv[2]);
  } else if (process.env.ZPTE_ENGINE_DIR) {
    candidates.push(process.env.ZPTE_ENGINE_DIR);
  } else {
    candidates.push(path.resolve(EXT_ROOT, '..', 'php-template-engine'));
    candidates.push(path.resolve(EXT_ROOT, 'php-template-engine'));
  }
  for (const candidate of candidates) {
    const dir = path.resolve(candidate);
    if (fs.existsSync(path.join(dir, 'Template.php'))) {
      return dir;
    }
  }
  fatal(
    `找不到引擎仓库（需要包含 Template.php）。已尝试：${candidates
      .map((item) => path.resolve(item))
      .join('、')}`
  );
}

/* ---------------- E6：渲染预览端到端（真实 php 进程） ---------------- */

async function smokeE6(engineDir) {
  const preview = require(path.join(EXT_ROOT, 'providers', 'preview.js'));

  // php 可用性
  try {
    execFileSync('php', ['-v'], { stdio: 'pipe' });
  } catch (error) {
    fatal('PATH 中找不到可用的 php 可执行文件，无法进行 E6 渲染冒烟。');
  }

  // 临时模板目录（用完即删）
  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zpte-smoke-e6-'));
  fs.mkdirSync(path.join(tplDir, 'partials'), { recursive: true });
  fs.writeFileSync(path.join(tplDir, 'ok.htm'), 'Hello {$name}');
  fs.writeFileSync(path.join(tplDir, 'main.htm'), 'A<!--{template partials/nav.htm}-->B');
  fs.writeFileSync(path.join(tplDir, 'partials', 'nav.htm'), 'NAV');
  fs.writeFileSync(path.join(tplDir, 'broken.htm'), '<!--{if $x}-->未闭合');

  const enginePath = path.join(engineDir, 'Template.php');
  const base = { phpPath: 'php', enginePath, tplDir, varsJson: '{}' };

  // ① 正常渲染：变量注入
  let result = await preview.renderTemplate({
    ...base,
    templateName: 'ok.htm',
    varsJson: '{"name":"ZPTE"}',
  });
  assert(result.ok === true, 'E6 正常模板应渲染成功');
  assert(result.html === 'Hello ZPTE', `E6 变量注入输出应为 "Hello ZPTE"（实际：${JSON.stringify(result.html)}）`);

  // ② 正常渲染：template 子目录包含链（outString 管线 + tplDir 解析）
  result = await preview.renderTemplate({ ...base, templateName: 'main.htm' });
  assert(
    result.ok === true && result.html === 'ANAVB',
    `E6 template 包含链输出应为 "ANAVB"（实际：${JSON.stringify(result.html)}）`
  );

  // ③ 引擎 halt（结构错误）→ 错误分支
  result = await preview.renderTemplate({ ...base, templateName: 'broken.htm' });
  assert(result.ok === false, 'E6 结构错误模板应走错误分支（ok:false）');
  assert(typeof result.error === 'string' && result.error.length > 0, 'E6 错误分支应携带非空错误文本');

  // ④ 模板不存在 → 错误分支
  result = await preview.renderTemplate({ ...base, templateName: 'nope.htm' });
  assert(result.ok === false, 'E6 模板不存在应走错误分支');

  // ⑤ 引擎路径不存在 → 错误分支
  result = await preview.renderTemplate({
    ...base,
    enginePath: path.join(tplDir, 'not-exists', 'Template.php'),
    templateName: 'ok.htm',
  });
  assert(result.ok === false, 'E6 引擎路径不存在应走错误分支');

  // ⑥ 模板名解析：tplDir 内子目录 / tplDir 之外
  assert(
    preview.resolveTemplateName(path.join(tplDir, 'partials', 'nav.htm'), tplDir) === 'partials/nav.htm',
    'E6 resolveTemplateName 应产出正斜杠相对路径'
  );
  assert(
    preview.resolveTemplateName(path.join(os.tmpdir(), 'outside.htm'), tplDir) === null,
    'E6 tplDir 之外的文档应返回 null'
  );

  // ⑦ Webview HTML：CSP 禁脚本 + 内容承载
  const previewHtml = preview.buildPreviewHtml('<p>正文</p>');
  assert(previewHtml.includes("script-src 'none'"), 'E6 预览 HTML 的 CSP 应包含 script-src \'none\'');
  assert(previewHtml.includes('<p>正文</p>'), 'E6 预览 HTML 应承载渲染结果');

  // ⑧ 错误面板：HTML 转义
  const errorHtml = preview.buildErrorHtml('<b>危险</b> & "引号"');
  assert(
    errorHtml.includes('&lt;b&gt;危险&lt;/b&gt; &amp; &quot;引号&quot;'),
    'E6 错误面板应对错误文本做 HTML 转义'
  );
  assert(errorHtml.includes("script-src 'none'"), 'E6 错误面板同样施加 CSP');

  // 清理引擎预览缓存目录（系统临时区，不污染工作区）
  fs.rmSync(path.join(os.tmpdir(), preview.CACHE_DIR_NAME), { recursive: true, force: true });

  return tplDir;
}

/* ---------------- 执行与清理 ---------------- */

const engineDir = resolveEngineDir();
let e6Dir = null;
try {
  e6Dir = await smokeE6(engineDir);
} catch (error) {
  fatal(`冒烟执行异常：${error.stack || error.message}`);
} finally {
  if (e6Dir) {
    fs.rmSync(e6Dir, { recursive: true, force: true });
  }
}

console.log('ZPTE E6 渲染预览冒烟（vscode 桩 + 真实引擎 php 进程；E4 已迁 LSP 由 smoke-lsp.mjs 覆盖）');
console.log(`  引擎仓库：${engineDir}`);
console.log(`  用例通过：${passed} 项`);
console.log('');
if (failures.length === 0) {
  console.log('✓ E6 渲染预览全部通过。');
  process.exit(0);
}
console.log(`✗ ${failures.length} 项断言失败：`);
for (const item of failures) {
  console.log(`  - ${item}`);
}
process.exit(1);
