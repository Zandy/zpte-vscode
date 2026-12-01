#!/usr/bin/env node
/**
 * E4/E6 冒烟脚本（0.4.0 新增，永久保留）
 *
 * 端到端验证两类新能力（vscode 桩 + 真实引擎 php 进程）：
 *
 *   E4 定义跳转（providers/definition.js）：
 *     在系统临时目录创建模板样例目录（include/extends/template/macro 样例），
 *     注入 vscode 桩后实例化 ZpteDefinitionProvider，断言：
 *       - include/include_once/template 路径跳转到 tplDir 下目标文件；
 *       - extends 无扩展名自动补 .htm、引号包裹形态可跳转；
 *       - 目标不存在 / 动态路径（含 $）/ literal 保护区 → 不跳转；
 *       - call 宏名跳到同文档 macro 定义处。
 *
 *   E6 渲染预览（providers/preview.js）：
 *     直接调用暴露的渲染管线纯函数 renderTemplate（spawn 真实 php 进程
 *     加载引擎 Template.php），断言：
 *       - 正常渲染输出（含 template 子目录包含链）；
 *       - 引擎 halt（结构错误）→ ok:false 错误分支；
 *       - 模板不存在 / 引擎路径不存在 → ok:false；
 *       - resolveTemplateName / buildPreviewHtml / buildErrorHtml 行为
 *         （含 CSP script-src 'none' 与 HTML 转义）。
 *
 * 用法：node scripts/smoke-e46.mjs（引擎定位规则与 check-data.mjs 一致，
 * 可用 ZPTE_ENGINE_DIR 或首个参数显式指定）
 * 退出码：0 = 全部通过；1 = 存在断言失败；2 = 环境错误
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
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
const vscode = require(stubPath);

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

/**
 * 构造冒烟用桩文档（提供 getText / offsetAt / positionAt / uri / languageId）
 * @param {string} text 文档全文
 * @param {string} fsPath 磁盘路径
 * @returns {object} 桩文档
 */
function makeStubDocument(text, fsPath) {
  const lineStarts = [];
  let cursor = 0;
  for (const line of text.split('\n')) {
    lineStarts.push(cursor);
    cursor += line.length + 1;
  }
  return {
    uri: vscode.Uri.file(fsPath),
    languageId: 'zpte',
    getText: () => text,
    offsetAt(position) {
      const line = Math.min(Math.max(position.line, 0), lineStarts.length - 1);
      return Math.min(lineStarts[line] + position.character, text.length);
    },
    positionAt(offset) {
      offset = Math.min(Math.max(offset, 0), text.length);
      let line = 0;
      while (line + 1 < lineStarts.length && lineStarts[line + 1] <= offset) {
        line += 1;
      }
      return new vscode.Position(line, offset - lineStarts[line]);
    },
  };
}

/**
 * 在桩文档的指定偏移处调用 provideDefinition
 * @param {object} provider 定义跳转 provider
 * @param {object} document 桩文档
 * @param {number} offset 光标绝对偏移
 * @returns {Promise<object|undefined>} 跳转目标
 */
async function definitionAt(provider, document, offset) {
  return provider.provideDefinition(document, document.positionAt(offset));
}

/* ---------------- 引擎定位（与 check-data.mjs 同规则） ---------------- */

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

/* ---------------- E4：定义跳转端到端 ---------------- */

async function smokeE4() {
  const { ZpteDefinitionProvider } = require(path.join(EXT_ROOT, 'providers', 'definition.js'));
  const delimiters = { logicLeft: '<!--{', logicRight: '}-->', varLeft: '{', varRight: '}' };
  vscode.__config.set('zpte.delimiters', delimiters);

  // 临时模板目录（用完即删）
  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zpte-smoke-e4-'));
  fs.mkdirSync(path.join(tplDir, 'partials'), { recursive: true });
  fs.writeFileSync(path.join(tplDir, 'base.htm'), '<title><!--{block name="t"}-->默认<!--{/block}--></title>');
  fs.writeFileSync(path.join(tplDir, 'partials', 'header.htm'), '<header>头</header>');
  fs.writeFileSync(path.join(tplDir, 'partials', 'nav.htm'), '<nav>导航</nav>');
  fs.writeFileSync(
    path.join(tplDir, 'page.htm'),
    '<!--{extends base}-->\n<!--{block name="t"}-->页面<!--{/block}-->'
  );
  fs.writeFileSync(path.join(tplDir, 'page-quoted.htm'), '<!--{extends "base.htm"}-->');
  fs.writeFileSync(
    path.join(tplDir, 'index.htm'),
    [
      '<!--{include partials/header.htm}-->',
      '<!--{include_once partials/header.htm}-->',
      '<!--{template partials/nav.htm}-->',
      '<!--{include missing.htm}-->',
      '<!--{include $dynamic/inc.php}-->',
      '<!--{literal}-->',
      '<!--{include inside-literal.htm}-->',
      '<!--{/literal}-->',
      '<!--{macro name="fmt" date=""}-->{echo $date}<!--{/macro}-->',
      '发布：<!--{call name="fmt" date="$d"}-->',
    ].join('\n')
  );
  vscode.__config.set('zpte.tplDir', tplDir);

  const provider = new ZpteDefinitionProvider();
  const indexPath = path.join(tplDir, 'index.htm');
  const indexText = fs.readFileSync(indexPath, 'utf8');
  const indexDoc = makeStubDocument(indexText, indexPath);
  const target = (offset) => definitionAt(provider, indexDoc, offset);

  // ① include：路径字符串 → 目标文件
  let result = await target(indexText.indexOf('partials/header.htm') + 2);
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'partials', 'header.htm'),
    'E4 include 路径应跳转到 partials/header.htm'
  );

  // ② include_once：同样跳转
  result = await target(indexText.indexOf('include_once partials/header.htm') + 'include_once '.length + 2);
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'partials', 'header.htm'),
    'E4 include_once 路径应跳转到 partials/header.htm'
  );

  // ③ template：子目录模板
  result = await target(indexText.indexOf('partials/nav.htm') + 2);
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'partials', 'nav.htm'),
    'E4 template 路径应跳转到 partials/nav.htm'
  );

  // ④ extends：无扩展名自动补 .htm
  const pageText = fs.readFileSync(path.join(tplDir, 'page.htm'), 'utf8');
  result = await definitionAt(provider, makeStubDocument(pageText, path.join(tplDir, 'page.htm')), pageText.indexOf('base') + 1);
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'base.htm'),
    'E4 extends 无扩展名应自动补 .htm 跳转到 base.htm'
  );

  // ⑤ extends：引号包裹形态
  const quotedText = fs.readFileSync(path.join(tplDir, 'page-quoted.htm'), 'utf8');
  result = await definitionAt(
    provider,
    makeStubDocument(quotedText, path.join(tplDir, 'page-quoted.htm')),
    quotedText.indexOf('base.htm') + 1
  );
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'base.htm'),
    'E4 extends 引号包裹形态应剥离引号跳转到 base.htm'
  );

  // ⑥ 目标不存在：静默不跳转
  result = await target(indexText.indexOf('missing.htm') + 2);
  assert(result === undefined, 'E4 目标不存在时应不跳转（undefined）');

  // ⑦ 动态路径（含 $）：不跳转
  result = await target(indexText.indexOf('$dynamic/inc.php') + 2);
  assert(result === undefined, 'E4 含 $ 的动态路径应不跳转');

  // ⑧ literal 保护区内的 include：不跳转
  result = await target(indexText.indexOf('inside-literal.htm') + 2);
  assert(result === undefined, 'E4 literal 字面块内的 include 应不跳转');

  // ⑨ 宏调用 → 同文档宏定义
  const macroDefOffset = indexText.indexOf('fmt', indexText.indexOf('<!--{macro'));
  result = await target(indexText.indexOf('name="fmt"', indexText.indexOf('<!--{call')) + 'name="'.length + 1);
  assert(
    result && result.uri.fsPath === indexPath,
    'E4 call 宏名应跳转到同文档 macro 定义（同文件）'
  );
  assert(
    result && result.range.start.line === indexDoc.positionAt(macroDefOffset).line,
    'E4 跳转目标应落在 macro 定义的 name 值处'
  );

  // ⑩ 光标不在任何目标上：不跳转
  result = await target(0);
  assert(result === undefined, 'E4 光标不在路径/宏名上时应不跳转');

  // ⑪ tplDir 留空：回退文档所在目录（index.htm 位于 tplDir 根，路径仍可解析）
  vscode.__config.set('zpte.tplDir', '');
  result = await target(indexText.indexOf('partials/header.htm') + 2);
  assert(
    result && result.uri.fsPath === path.join(tplDir, 'partials', 'header.htm'),
    'E4 tplDir 留空应回退文档所在目录解析'
  );
  vscode.__config.set('zpte.tplDir', tplDir);

  return tplDir;
}

/* ---------------- E6：渲染预览端到端（真实 php 进程） ---------------- */

async function smokeE6(engineDir) {
  const preview = require(path.join(EXT_ROOT, 'providers', 'preview.js'));

  // php 可用性
  try {
    require('node:child_process').execFileSync('php', ['-v'], { stdio: 'pipe' });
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
let e4Dir = null;
let e6Dir = null;
try {
  e4Dir = await smokeE4();
  e6Dir = await smokeE6(engineDir);
} catch (error) {
  fatal(`冒烟执行异常：${error.stack || error.message}`);
} finally {
  if (e4Dir) {
    fs.rmSync(e4Dir, { recursive: true, force: true });
  }
  if (e6Dir) {
    fs.rmSync(e6Dir, { recursive: true, force: true });
  }
}

console.log('ZPTE E4/E6 冒烟（vscode 桩 + 真实引擎 php 进程）');
console.log(`  引擎仓库：${engineDir}`);
console.log(`  用例通过：${passed} 项`);
console.log('');
if (failures.length === 0) {
  console.log('✓ E4 定义跳转与 E6 渲染预览全部通过。');
  process.exit(0);
}
console.log(`✗ ${failures.length} 项断言失败：`);
for (const item of failures) {
  console.log(`  - ${item}`);
}
process.exit(1);
