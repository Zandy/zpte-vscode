#!/usr/bin/env node
/**
 * E6 渲染预览冒烟脚本（0.4.0 新增；0.5.0 起仅覆盖预览——语义能力已迁 LSP）
 *
 * 端到端验证渲染预览管线（providers/preview.js）：vscode 桩 + 真实引擎
 * php 进程，直接调用暴露的纯函数断言：
 *   - 正常渲染输出（变量注入 + template 子目录包含链，走真实 spawn）；
 *   - 引擎 halt（结构错误）/ 模板不存在 / 引擎路径不存在 → 错误分支；
 *   - resolveTemplateName / buildPreviewHtml（nonce CSP script-src 'nonce-…'）/
 *     buildErrorHtml（HTML 转义）行为；
 *   - 预览加载引擎内置插件（component/props/cache/裸 defer/script 默认禁用/event halt）；
 *   - 改名引擎不加载同级插件，独立引擎无 plugins 目录时正常回退。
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
  fs.writeFileSync(
    path.join(tplDir, 'card.htm'),
    '<!--{props title="默认" count:int="0"}--><p>{$title}:{$count}</p>\n'
  );
  fs.writeFileSync(
    path.join(tplDir, 'component.htm'),
    'A<!--{component name="card.htm" title="Hi" count="2"}--><!--{/component}-->B'
  );
  fs.writeFileSync(
    path.join(tplDir, 'component-default.htm'),
    '<!--{component name="card.htm"}--><!--{/component}-->'
  );
  fs.writeFileSync(
    path.join(tplDir, 'cached-card.htm'),
    '<!--{props label="x"}--><b>{$label}</b>'
  );
  fs.writeFileSync(
    path.join(tplDir, 'cached.htm'),
    '<!--{component name="cached-card.htm" cache="300" cache-tags="zpte-preview-smoke"}--><!--{/component}-->'
  );
  fs.writeFileSync(path.join(tplDir, 'slow.htm'), 'SLOW-COMPONENT');
  fs.writeFileSync(
    path.join(tplDir, 'defer-append.htm'),
    'HEAD<!--{component name="slow.htm" defer}-->FALLBACK<!--{/component}-->TAIL'
  );
  fs.writeFileSync(
    path.join(tplDir, 'defer-script.htm'),
    'HEAD<!--{component name="slow.htm" defer="script"}-->FALLBACK<!--{/component}-->TAIL'
  );
  fs.writeFileSync(
    path.join(tplDir, 'defer-event.htm'),
    'HEAD<!--{component name="slow.htm" defer="event"}-->FALLBACK<!--{/component}-->TAIL'
  );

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

  // ⑦ Webview HTML：nonce CSP + 内容承载 + 诊断覆盖层
  const diagSample = [
    { severity: 0, code: 'ZTE103', message: '交错嵌套——\'/loop\'（第 1 行）与最近未闭合的 \'if\'（第 1 行）不匹配', line: 0, character: 30 },
    { severity: 1, code: '', message: '<script>alert(1)</script> 消息需转义', line: 2, character: 4 },
  ];
  const previewHtml = preview.buildPreviewHtml('<p>正文</p>', diagSample);
  assert(previewHtml.includes("script-src 'nonce-"), 'E6 预览 HTML 的 CSP 应为 nonce 脚本放行');
  assert(!previewHtml.includes("script-src 'none'"), 'E6 预览 HTML 不应再禁一切脚本（诊断跳转需要 postMessage）');
  assert(previewHtml.includes('<p>正文</p>'), 'E6 预览 HTML 应承载渲染结果');
  assert(previewHtml.includes('id="zpte-diag"'), 'E6 预览 HTML 应包含诊断覆盖层容器');
  assert(previewHtml.includes('dataset.line') && previewHtml.includes('"line":0,'), 'E6 覆盖层脚本应生成可点击坐标条目（dataset.line + 初始 JSON 坐标）');
  assert(previewHtml.includes('acquireVsCodeApi'), 'E6 引导脚本应使用 acquireVsCodeApi');
  assert(!previewHtml.includes('<script>alert'), 'E6 诊断消息中的脚本标记必须被转义');
  assert(previewHtml.includes('\\u003c'), 'E6 诊断 JSON 数据中的 < 应转义为 \\u003c');

  // ⑧ 错误面板：HTML 转义
  const errorHtml = preview.buildErrorHtml('<b>危险</b> & "引号"');
  assert(
    errorHtml.includes('&lt;b&gt;危险&lt;/b&gt; &amp; &quot;引号&quot;'),
    'E6 错误面板应对错误文本做 HTML 转义'
  );
  const errorHtml2 = preview.buildErrorHtml('引擎 halt 示例', diagSample);
  assert(errorHtml2.includes("script-src 'nonce-"), 'E6 错误面板同样施加 nonce CSP');
  assert(errorHtml2.includes('id="zpte-diag"'), 'E6 错误面板同样携带诊断覆盖层');

  // ⑨ 脏内容直传渲染：content 非空时写 tplDir 临时文件渲染，finally 必删
  result = await preview.renderTemplate({
    ...base,
    templateName: 'ok.htm',
    content: 'X<!--{template partials/nav.htm}-->Y',
  });
  assert(result.ok === true, 'E6 脏内容渲染应成功');
  assert(result.html === 'XNAVY', `E6 脏内容应参与渲染（include 链保持）（实际：${JSON.stringify(result.html)}）`);
  const stale = fs.readdirSync(tplDir).filter((f) => f.startsWith(preview.DIRTY_PREFIX));
  assert(stale.length === 0, `E6 脏内容临时文件渲染后必须清理（残留：${JSON.stringify(stale)}）`);

  // ⑩ 组件 / props / cache：按引擎目录存在性加载 plugins/builtin.php
  result = await preview.renderTemplate({ ...base, templateName: 'component.htm' });
  assert(result.ok === true, 'E6 component 应渲染成功（预览加载 plugins/builtin.php）');
  assert(
    typeof result.html === 'string' &&
      result.html.includes('<p>Hi:2</p>') &&
      result.html.startsWith('A') &&
      result.html.trimEnd().endsWith('B'),
    `E6 component 应输出组件内容（props 传参 + int 强转）（实际：${JSON.stringify(result.html)}）`
  );
  result = await preview.renderTemplate({ ...base, templateName: 'component-default.htm' });
  assert(
    result.ok === true && typeof result.html === 'string' && result.html.includes('<p>默认:0</p>'),
    `E6 props 未传时应使用默认值（实际：${JSON.stringify(result.html)}）`
  );

  const cacheRoot = path.join(os.tmpdir(), preview.CACHE_DIR_NAME);
  fs.rmSync(cacheRoot, { recursive: true, force: true });
  result = await preview.renderTemplate({ ...base, templateName: 'cached.htm' });
  assert(
    result.ok === true && typeof result.html === 'string' && result.html.includes('<b>x</b>'),
    `E6 组件 cache 应正常渲染（实际：${JSON.stringify(result.html)}）`
  );
  const fragmentDir = path.join(cacheRoot, 'fragments');
  const cacheFiles = fs.existsSync(fragmentDir)
    ? fs.readdirSync(fragmentDir).filter((name) => name.endsWith('.cache'))
    : [];
  assert(
    cacheFiles.length > 0,
    `E6 组件 cache 应写入 fragments/*.cache 缓存文件（实际：${JSON.stringify(cacheFiles)}）`
  );

  // ⑪ defer 非流式语义：append 由 shutdown 追加；script 默认禁用；event 明确 halt
  result = await preview.renderTemplate({ ...base, templateName: 'defer-append.htm' });
  const appendHtml = typeof result.html === 'string' ? result.html : '';
  assert(result.ok === true, 'E6 裸 defer（append）非流式应渲染成功');
  assert(
    appendHtml.includes('HEAD') && appendHtml.includes('TAIL') && appendHtml.includes('<!--zpte-defer:'),
    `E6 裸 defer 首屏应保留占位注释（实际：${JSON.stringify(appendHtml)}）`
  );
  assert(
    appendHtml.includes('SLOW-COMPONENT') &&
      appendHtml.indexOf('TAIL') < appendHtml.indexOf('SLOW-COMPONENT'),
    `E6 append 慢组件内容应由 shutdown 追加在主输出之后（实际：${JSON.stringify(appendHtml)}）`
  );

  result = await preview.renderTemplate({ ...base, templateName: 'defer-script.htm' });
  const scriptHtml = typeof result.html === 'string' ? result.html : '';
  assert(result.ok === true, 'E6 defer="script" 默认禁用时应正常返回（不 halt）');
  assert(
    scriptHtml.includes('FALLBACK') && !scriptHtml.includes('<script'),
    `E6 defer="script" 默认禁用应保留 fallback 且不输出回填脚本（实际：${JSON.stringify(scriptHtml)}）`
  );
  assert(
    scriptHtml.includes('<!--zpte-defer-disabled:'),
    `E6 defer="script" 默认禁用应输出 disabled 标记（实际：${JSON.stringify(scriptHtml)}）`
  );

  result = await preview.renderTemplate({ ...base, templateName: 'defer-event.htm' });
  assert(result.ok === false, 'E6 defer="event" 在非流式 outString() 下应 halt（错误分支）');
  assert(
    typeof result.error === 'string' && result.error.includes('defer="event"'),
    `E6 defer="event" 错误文本应说明非流式不支持（实际：${JSON.stringify(result.error)}）`
  );

  // ⑫ 改名引擎文件：同级 plugins 不得自动加载（标记文件可直接观察两个入口是否执行）
  const renamedEngineDir = path.join(tplDir, 'renamed-engine');
  const renamedPluginDir = path.join(renamedEngineDir, 'plugins');
  const renamedEnginePath = path.join(renamedEngineDir, 'RenamedEngine.php');
  fs.mkdirSync(renamedPluginDir, { recursive: true });
  fs.copyFileSync(enginePath, renamedEnginePath);
  fs.writeFileSync(path.join(renamedPluginDir, 'builtin.php'), "<?php echo 'RENAMED_BUILTIN_LOADED';");
  fs.writeFileSync(path.join(renamedPluginDir, 'component-defer.php'), "<?php echo 'RENAMED_DEFER_LOADED';");
  result = await preview.renderTemplate({
    ...base,
    enginePath: renamedEnginePath,
    templateName: 'ok.htm',
    varsJson: '{"name":"ZPTE"}',
  });
  assert(result.ok === true, `E6 改名引擎文件应正常渲染（实际：${JSON.stringify(result.error)}）`);
  assert(
    result.html === 'Hello ZPTE',
    `E6 改名引擎文件不得加载同级 builtin.php / component-defer.php（实际：${JSON.stringify(result.html)}）`
  );

  // ⑬ 独立引擎文件：无 plugins 目录时普通模板回退渲染不受影响
  const standaloneEngineDir = path.join(tplDir, 'standalone-engine');
  const standaloneEnginePath = path.join(standaloneEngineDir, 'Template.php');
  fs.mkdirSync(standaloneEngineDir, { recursive: true });
  fs.copyFileSync(enginePath, standaloneEnginePath);
  result = await preview.renderTemplate({
    ...base,
    enginePath: standaloneEnginePath,
    templateName: 'ok.htm',
    varsJson: '{"name":"Standalone"}',
  });
  assert(
    result.ok === true && result.html === 'Hello Standalone',
    `E6 独立引擎文件无 plugins 目录应回退正常渲染（实际：${JSON.stringify(result)}）`
  );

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
