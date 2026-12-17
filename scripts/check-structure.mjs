#!/usr/bin/env node
/**
 * 扩展结构静态自检脚本（0.3.0 新增；0.4.0 覆盖预览；0.5.0 覆盖 LSP-first）
 *
 * 不依赖 VSCode 运行环境，静态断言 package.json 贡献点与实现代码的一致性：
 *   1. package.json 可解析、版本号、入口、activationEvents、engines.vscode
 *      与 vscode-languageclient 的要求一致（该包是官方 LSP client 运行时依赖）；
 *   2. contributes.configuration 恰好 9 键（phpPath/enginePath/tplDir/
 *      serverPath/previewVars + delimiters 四键），默认值正确；
 *   3. semanticTokenTypes/semanticTokenScopes 已删除（legend 由 server 下发，
 *      共享契约 tokenTypes：directive/directiveClose/output/filter/string/
 *      commentLiteral——本脚本仅注释备注，消费由 vscode-languageclient
 *      dynamicRegistration 自动完成）；
 *   4. zpte.preview 命令与 editor/title、commandPalette 菜单贡献完整；
 *      preview.js 的 Webview 沙箱安全项落实；
 *   5. providers 目录精简：仅剩 language-client.js + preview.js；0.4.0 及
 *      之前的内联语义 provider（已迁 LSP）与内嵌数据（data/zpte.json、
 *      check-data.mjs）不得残留——残留即漂移；
 *   6. LSP client 激活逻辑存在（extension.js 装配 + language-client.js 的
 *      initializationOptions 共享契约/documentSelector/输出通道/php 拉起）；
 *   7. server/ 打包工件完整（bin/zpte-lsp + src/Server.php + src/Handlers.php
 *      + data/zpte.json + BUILD-INFO.txt）——语义部分依赖 server 进程，静态
 *      断言只管工件与装配代码；协议行为由 scripts/smoke-lsp.mjs 端到端覆盖；
 *   8. CHANGELOG/README 关键段落；
 *   9. 全部 JS 文件通过 node --check 语法检查。
 *
 * 用法：node scripts/check-structure.mjs（或 npm run check-structure）
 * 退出码：0 = 全部通过；1 = 存在断言失败
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(HERE, '..');

const errors = [];

/**
 * 记录断言失败
 * @param {string} message 中文失败说明
 * @returns {void}
 */
function fail(message) {
  errors.push(message);
}

/**
 * 断言条件成立
 * @param {boolean} condition 条件
 * @param {string} message 失败说明
 * @returns {void}
 */
function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

/* ---------------- package.json ---------------- */

const pkgPath = path.join(EXT_ROOT, 'package.json');
let pkg = null;
try {
  pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
} catch (error) {
  console.error(`✗ package.json 不是合法 JSON：${error.message}`);
  process.exit(1);
}

assert(/^\d+\.\d+\.\d+$/.test(pkg.version), `package.json version 应为语义化版本（当前 ${pkg.version}）`);
assert(pkg.main === './extension.js', 'package.json main 应为 ./extension.js');
assert(
  Array.isArray(pkg.activationEvents) &&
    pkg.activationEvents.includes('onLanguage:zpte') &&
    pkg.activationEvents.includes('onLanguage:html'),
  'activationEvents 应包含 onLanguage:zpte 与 onLanguage:html（server documentSelector 两语言）'
);
const zpteLanguage = (pkg.contributes?.languages || []).find((lang) => lang && lang.id === 'zpte');
assert(
  zpteLanguage &&
    Array.isArray(zpteLanguage.extensions) &&
    zpteLanguage.extensions.includes('.zpte') &&
    zpteLanguage.extensions.includes('.zpte.htm'),
  'contributes.languages[zpte].extensions 应同时包含 .zpte 与 .zpte.htm'
);

// vscode-languageclient 运行时依赖 + engines.vscode 与其要求一致（如实调整）
const depName = 'vscode-languageclient';
assert(
  pkg.dependencies && typeof pkg.dependencies[depName] === 'string',
  `package.json dependencies 应包含 ${depName}（官方 LSP client 包）`
);
const depPkgPath = path.join(EXT_ROOT, 'node_modules', depName, 'package.json');
let depEnginesVscode = null;
if (fs.existsSync(depPkgPath)) {
  try {
    depEnginesVscode = JSON.parse(fs.readFileSync(depPkgPath, 'utf8')).engines?.vscode || null;
  } catch (error) {
    fail(`node_modules/${depName}/package.json 不可解析：${error.message}`);
  }
  assert(
    depEnginesVscode && pkg.engines?.vscode === depEnginesVscode,
    `engines.vscode 应与 ${depName} 的要求一致（${depEnginesVscode || '未知'}，当前 ${pkg.engines?.vscode || '缺失'}）`
  );
} else {
  fail(`依赖未安装：node_modules/${depName} 缺失——请先运行 npm install`);
}

/* ---------------- configuration 9 键 ---------------- */

const EXPECTED_CONFIG_KEYS = [
  'zpte.phpPath',
  'zpte.enginePath',
  'zpte.tplDir',
  'zpte.serverPath',
  'zpte.previewVars',
  'zpte.preview.liveReload',
  'zpte.preview.liveReloadDelay',
  'zpte.delimiters.logicLeft',
  'zpte.delimiters.logicRight',
  'zpte.delimiters.varLeft',
  'zpte.delimiters.varRight',
];

const configProperties = pkg.contributes?.configuration?.properties;
assert(
  configProperties && typeof configProperties === 'object',
  'contributes.configuration.properties 缺失'
);

const actualConfigKeys = Object.keys(configProperties || {}).sort();
assert(
  JSON.stringify(actualConfigKeys) === JSON.stringify([...EXPECTED_CONFIG_KEYS].sort()),
  `configuration 应恰好包含 11 键 ${EXPECTED_CONFIG_KEYS.join('、')}（实际：${actualConfigKeys.join('、') || '无'}）`
);

// 默认值（定界符与 TextMate grammar / server 默认一致 = 引擎常量默认值）
const expectedDefaults = {
  'zpte.phpPath': 'php',
  'zpte.enginePath': '',
  'zpte.tplDir': '',
  'zpte.serverPath': '',
  'zpte.previewVars': '{}',
  'zpte.delimiters.logicLeft': '<!--{',
  'zpte.delimiters.logicRight': '}-->',
  'zpte.delimiters.varLeft': '{',
  'zpte.delimiters.varRight': '}',
};
for (const [key, expected] of Object.entries(expectedDefaults)) {
  assert(
    configProperties?.[key]?.default === expected,
    `配置 ${key} 默认值应为 ${JSON.stringify(expected)}`
  );
  assert(
    configProperties?.[key]?.type === 'string',
    `配置 ${key} 应为 string 类型`
  );
  assert(
    typeof configProperties?.[key]?.description === 'string' &&
      configProperties[key].description.length > 0,
    `配置 ${key} 应有中文说明（description）`
  );
}

/* ---------------- 语义 token：legend 归属 server ---------------- */

// 0.5.0 起扩展不再声明 semanticTokenTypes/semanticTokenScopes——legend 由
// server 下发（共享契约 tokenTypes：directive/directiveClose/output/filter/
// string/commentLiteral），消费走 vscode-languageclient dynamicRegistration。
assert(
  !pkg.contributes?.semanticTokenTypes,
  'semanticTokenTypes 应已删除（legend 由 zpte-language-server 下发，扩展不得再内嵌副本）'
);
assert(
  !pkg.contributes?.semanticTokenScopes,
  'semanticTokenScopes 应已删除（同上）'
);

/* ---------------- zpte.preview 命令与 Webview 沙箱 ---------------- */

const commands = pkg.contributes?.commands || [];
const previewCommand = commands.find((item) => item.command === 'zpte.preview');
assert(previewCommand, 'contributes.commands 应注册 zpte.preview 命令');
assert(
  previewCommand && typeof previewCommand.title === 'string' && previewCommand.title.length > 0,
  'zpte.preview 命令应有中文标题'
);
const menus = pkg.contributes?.menus || {};
assert(
  Array.isArray(menus['editor/title']) &&
    menus['editor/title'].some((item) => item.command === 'zpte.preview'),
  'menus.editor/title 应放置 zpte.preview（编辑器标题按钮）'
);
assert(
  Array.isArray(menus.commandPalette) &&
    menus.commandPalette.some((item) => item.command === 'zpte.preview'),
  'menus.commandPalette 应包含 zpte.preview（命令面板可见性控制）'
);

const previewSource = fs.readFileSync(path.join(EXT_ROOT, 'providers', 'preview.js'), 'utf8');
assert(
  previewSource.includes('createWebviewPanel'),
  'providers/preview.js 应创建 Webview 面板（createWebviewPanel）'
);
assert(
  /enableScripts:\s*true/.test(previewSource),
  'providers/preview.js 应设置 enableScripts: true（诊断跳转/热刷新需要 postMessage）'
);
assert(
  /localResourceRoots:\s*\[\]/.test(previewSource),
  'providers/preview.js 应设置 localResourceRoots: []（不放行本地资源）'
);
assert(
  previewSource.includes("script-src 'nonce-"),
  "providers/preview.js 的 CSP 应以 nonce 放行引导脚本（script-src 'nonce-…'）"
);
assert(
  previewSource.includes('onDidSaveTextDocument'),
  'providers/preview.js 应监听 onDidSaveTextDocument（保存自动刷新）'
);
assert(
  previewSource.includes('onDidChangeTextDocument'),
  'providers/preview.js 应监听 onDidChangeTextDocument（输入防抖热刷新）'
);
assert(
  previewSource.includes('onDidChangeDiagnostics'),
  'providers/preview.js 应监听 onDidChangeDiagnostics（诊断覆盖层实时刷新）'
);
assert(
  previewSource.includes('acquireVsCodeApi'),
  'providers/preview.js 引导脚本应使用 acquireVsCodeApi（postMessage 通道）'
);

/* ---------------- providers 目录精简（残留即漂移） ---------------- */

const providersDir = path.join(EXT_ROOT, 'providers');
const REQUIRED_PROVIDERS = ['language-client.js', 'preview.js'];
for (const file of REQUIRED_PROVIDERS) {
  assert(fs.existsSync(path.join(providersDir, file)), `缺少 providers/${file}`);
}
// 已迁 LSP 的内联实现（0.5.0 删除）：残留即双实现漂移
const REMOVED_PROVIDERS = [
  'completion.js',
  'hover.js',
  'diagnostics.js',
  'definition.js',
  'document-symbols.js',
  'folding-ranges.js',
  'semantic-tokens.js',
  'common.js',
  'scanner.js',
];
for (const file of REMOVED_PROVIDERS) {
  assert(
    !fs.existsSync(path.join(providersDir, file)),
    `providers/${file} 应已删除（语义能力由 zpte-language-server 供给，禁止内联双实现）`
  );
}
// 内嵌数据与漂移检测一并退役（数据所有权移交 server 仓库）
assert(
  !fs.existsSync(path.join(EXT_ROOT, 'data', 'zpte.json')),
  'data/zpte.json 应已删除（语言数据唯一来源为 server 仓库/打包工件 server/data/zpte.json）'
);
assert(
  !fs.existsSync(path.join(EXT_ROOT, 'scripts', 'check-data.mjs')),
  'scripts/check-data.mjs 应已删除（漂移检测随数据所有权移交 server 仓库）'
);
assert(
  pkg.scripts?.['check-data'] === undefined,
  'package.json scripts 不应再包含 check-data（已随数据移交退役）'
);

/* ---------------- LSP client 激活逻辑 ---------------- */

const entrySource = fs.readFileSync(path.join(EXT_ROOT, 'extension.js'), 'utf8');
assert(
  entrySource.includes('./providers/language-client'),
  'extension.js 应 require ./providers/language-client（LSP client 装配）'
);
assert(
  entrySource.includes('./providers/preview'),
  'extension.js 应 require ./providers/preview（渲染预览，VSCode 特有自留）'
);
assert(
  entrySource.includes('createLanguageClient') && entrySource.includes('client.start()'),
  'extension.js 应装配并启动 LanguageClient'
);
assert(
  entrySource.includes('onDidChangeConfiguration') && entrySource.includes('client.restart()'),
  'extension.js 应监听 zpte.* 配置变更并重启 server（initializationOptions 生效方式）'
);
assert(
  entrySource.includes('ZptePreviewController'),
  'extension.js 应挂接渲染预览控制器（ZptePreviewController）'
);

const clientSource = fs.readFileSync(path.join(EXT_ROOT, 'providers', 'language-client.js'), 'utf8');
assert(
  clientSource.includes("require('vscode-languageclient')") && clientSource.includes('LanguageClient'),
  'providers/language-client.js 应使用 vscode-languageclient 官方包装配 LanguageClient'
);
assert(
  clientSource.includes('buildInitializationOptions') &&
    clientSource.includes('tplDir') &&
    clientSource.includes('enginePath') &&
    clientSource.includes('delimiters'),
  'providers/language-client.js 应按共享契约组装 initializationOptions（zpte.tplDir/enginePath/delimiters）'
);
assert(
  clientSource.includes('ZPTE Language Server'),
  'providers/language-client.js 输出通道名应为 ZPTE Language Server'
);
assert(
  clientSource.includes("'zpte'") && clientSource.includes("'html'"),
  'providers/language-client.js documentSelector 应覆盖 zpte + html'
);
assert(
  clientSource.includes('spawnSync') || clientSource.includes('spawn'),
  'providers/language-client.js 应做 php 拉起前体检（php 不可用给中文提示）'
);
assert(
  clientSource.includes('serverPath'),
  'providers/language-client.js 应支持 zpte.serverPath 覆盖内置 server（开发调试）'
);
assert(
  clientSource.includes('server/bin/zpte-lsp') || clientSource.includes("join(context.extensionUri.fsPath, 'server'"),
  'providers/language-client.js 应默认使用内置打包工件 server/bin/zpte-lsp'
);

/* ---------------- server 打包工件 ---------------- */

// 语义部分依赖 server 进程（本机无法静态执行）——静态断言工件完整与装配
// 代码存在；协议行为由 scripts/smoke-lsp.mjs 真实 JSON-RPC 端到端覆盖。
const SERVER_ARTIFACTS = [
  'server/bin/zpte-lsp',
  'server/src/Server.php',
  'server/src/Handlers.php',
  'server/src/CompletionProvider.php',
  'server/src/HoverProvider.php',
  'server/src/DefinitionProvider.php',
  'server/src/StructureScanner.php',
  'server/src/EngineBridge.php',
  'server/data/zpte.json',
  'server/BUILD-INFO.txt',
];
for (const rel of SERVER_ARTIFACTS) {
  assert(fs.existsSync(path.join(EXT_ROOT, rel)), `server 打包工件缺失：${rel}（运行 npm run build-server 重建）`);
}
assert(
  fs.existsSync(path.join(EXT_ROOT, 'scripts', 'build-server.mjs')),
  '缺少 scripts/build-server.mjs（server 打包工件构建脚本）'
);
// .vscodeignore 不得忽略 server/ 与 node_modules（工件与运行时依赖随包分发）
const vscodeIgnore = fs.readFileSync(path.join(EXT_ROOT, '.vscodeignore'), 'utf8');
const ignoreLines = vscodeIgnore
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.length > 0 && !line.startsWith('#'));
assert(
  !ignoreLines.some((line) => line === 'server' || line === 'server/' || line === 'server/**'),
  '.vscodeignore 不应忽略 server/（内置语言服务器工件必须随 vsix 分发）'
);
assert(
  !ignoreLines.some((line) => line === 'node_modules/' || line === 'node_modules'),
  '.vscodeignore 不应忽略 node_modules/（vscode-languageclient 运行时依赖必须随包分发）'
);

/* ---------------- CHANGELOG / README ---------------- */

const changelog = fs.readFileSync(path.join(EXT_ROOT, 'CHANGELOG.md'), 'utf8');
const versionHeading = new RegExp(`^## ${pkg.version.replace(/\./g, '\\.')} — \\d{4}-\\d{2}-\\d{2}$`, 'm');
assert(versionHeading.test(changelog), `CHANGELOG.md 应包含 ${pkg.version} 的行首日期段头`);
assert(changelog.includes('## 0.4.0'), 'CHANGELOG.md 应保留 0.4.0 段落');
const readme = fs.readFileSync(path.join(EXT_ROOT, 'README.md'), 'utf8');
for (const keyword of [
  'zpte-language-server',
  'vscode-languageclient',
  'LSP',
  'zpte.serverPath',
  'zpte.tplDir',
  'zpte.previewVars',
  'zpte.preview',
  '已知限制',
]) {
  assert(readme.includes(keyword), `README.md 应包含「${keyword}」说明`);
}

/* ---------------- node --check 语法检查 ---------------- */

const jsFiles = [
  path.join(EXT_ROOT, 'extension.js'),
  ...REQUIRED_PROVIDERS.map((file) => path.join(EXT_ROOT, 'providers', file)),
  path.join(EXT_ROOT, 'scripts', 'vscode-stub.cjs'),
];
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`node --check 未通过：${path.relative(EXT_ROOT, file)}\n${error.stderr}`);
  }
}

/* ---------------- 输出结果 ---------------- */

console.log('ZPTE 扩展结构自检（0.5.0 LSP-first）');
console.log(`  清单：${pkgPath}`);
console.log(`  版本：${pkg.version}（engines.vscode ${pkg.engines?.vscode}，依赖 vscode-languageclient ${pkg.dependencies?.[depName]}）`);
console.log(`  配置键：${actualConfigKeys.length} 个`);
console.log(`  providers：${REQUIRED_PROVIDERS.join('、')}（内联语义实现已迁 LSP）`);
console.log(`  server 工件：${SERVER_ARTIFACTS.length} 项断言`);
console.log(`  语法检查：${jsFiles.length} 个文件（node --check；脚本 .mjs 由执行本身覆盖）`);
console.log('');

if (errors.length === 0) {
  console.log('✓ LSP-first 贡献点完整，server 工件齐备，双实现残留为零。');
  process.exit(0);
}

console.log(`✗ 检测到 ${errors.length} 处结构问题：`);
for (const item of errors) {
  console.log(`  - ${item}`);
}
process.exit(1);
