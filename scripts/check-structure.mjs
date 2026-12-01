#!/usr/bin/env node
/**
 * 扩展结构静态自检脚本（0.3.0 新增）
 *
 * 不依赖 VSCode 运行环境，静态断言 package.json 贡献点与实现代码的一致性：
 *   1. package.json 可解析、版本号、入口与 activationEvents 完整；
 *   2. contributes.configuration 恰好 6 键（phpPath/enginePath +
 *      delimiters.logicLeft/logicRight/varLeft/varRight），默认值与
 *      data/zpte.json 的定界符一致；
 *   3. contributes.semanticTokenTypes 图例与 providers/semantic-tokens.js
 *      中 provider 实际声明的 TOKEN_TYPES 严格一致；
 *   4. semanticTokenScopes 为全部图例类型提供 TextMate scope 回退；
 *   5. providers 注册齐全（补全/悬停/语义 token/大纲/折叠/诊断集合）；
 *   6. 全部 JS 文件通过 node --check 语法检查。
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

assert(pkg.version === '0.3.0', `package.json version 应为 0.3.0（当前 ${pkg.version}）`);
assert(pkg.main === './extension.js', 'package.json main 应为 ./extension.js');
assert(
  Array.isArray(pkg.activationEvents) && pkg.activationEvents.includes('onLanguage:zpte'),
  'activationEvents 应包含 onLanguage:zpte（.html 诊断依赖 onLanguage:html 亦应声明）'
);
assert(
  pkg.engines && typeof pkg.engines.vscode === 'string',
  'engines.vscode 缺失'
);

/* ---------------- configuration 6 键 ---------------- */

const EXPECTED_CONFIG_KEYS = [
  'zpte.phpPath',
  'zpte.enginePath',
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
  `configuration 应恰好包含 6 键 ${EXPECTED_CONFIG_KEYS.join('、')}（实际：${actualConfigKeys.join('、') || '无'}）`
);

for (const key of EXPECTED_CONFIG_KEYS) {
  const prop = configProperties?.[key];
  assert(prop && prop.type === 'string', `配置 ${key} 应为 string 类型`);
  assert(
    prop && typeof prop.default === 'string',
    `配置 ${key} 应有字符串默认值`
  );
  assert(
    prop && typeof prop.description === 'string' && prop.description.length > 0,
    `配置 ${key} 应有中文说明（description）`
  );
}

// 定界符默认值与 data/zpte.json 一致（唯一数据源原则）
const dataPath = path.join(EXT_ROOT, 'data', 'zpte.json');
let data = null;
try {
  data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
} catch (error) {
  fail(`data/zpte.json 不是合法 JSON：${error.message}`);
}
if (data && configProperties) {
  const expectedDefaults = {
    'zpte.delimiters.logicLeft': data.delimiters?.logic?.[0],
    'zpte.delimiters.logicRight': data.delimiters?.logic?.[1],
    'zpte.delimiters.varLeft': data.delimiters?.output?.[0],
    'zpte.delimiters.varRight': data.delimiters?.output?.[1],
  };
  for (const [key, expected] of Object.entries(expectedDefaults)) {
    assert(
      configProperties[key]?.default === expected,
      `配置 ${key} 默认值应为 ${JSON.stringify(expected)}（与 data/zpte.json 一致）`
    );
  }
  assert(
    configProperties['zpte.phpPath']?.default === 'php',
    '配置 zpte.phpPath 默认值应为 "php"'
  );
  assert(
    configProperties['zpte.enginePath']?.default === '',
    '配置 zpte.enginePath 默认值应为空串（诊断默认禁用）'
  );
}

/* ---------------- 语义 token 图例一致性 ---------------- */

// 从 provider 源码提取 TOKEN_TYPES 数组（保持数组字面量格式简单以便静态解析）
const semanticSource = fs.readFileSync(
  path.join(EXT_ROOT, 'providers', 'semantic-tokens.js'),
  'utf8'
);
const legendMatch = /const\s+TOKEN_TYPES\s*=\s*\[([\s\S]*?)\];/.exec(semanticSource);
assert(legendMatch, 'providers/semantic-tokens.js 应导出 TOKEN_TYPES 数组字面量');
const providerTokenTypes = legendMatch
  ? [...legendMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1])
  : [];

const contributedTokenTypes = (pkg.contributes?.semanticTokenTypes || []).map((item) => item.id);
assert(
  JSON.stringify([...contributedTokenTypes].sort()) === JSON.stringify([...providerTokenTypes].sort()),
  `semanticTokenTypes 图例应与 provider 的 TOKEN_TYPES 一致：provider=[${providerTokenTypes.join('、')}]，package.json=[${contributedTokenTypes.join('、')}]`
);

// 每个图例类型都应提供 TextMate scope 回退（semanticTokenScopes）
const scopesMap = pkg.contributes?.semanticTokenScopes?.[0]?.scopes || {};
for (const type of providerTokenTypes) {
  assert(
    Array.isArray(scopesMap[type]) && scopesMap[type].length > 0,
    `semanticTokenScopes 应为类型 ${type} 提供 scope 回退`
  );
}

/* ---------------- providers 注册齐全 ---------------- */

const entrySource = fs.readFileSync(path.join(EXT_ROOT, 'extension.js'), 'utf8');
const REQUIRED_REGISTRATIONS = [
  'registerCompletionItemProvider',
  'registerHoverProvider',
  'registerDocumentSemanticTokensProvider',
  'registerDocumentSymbolProvider',
  'registerFoldingRangeProvider',
];
for (const call of REQUIRED_REGISTRATIONS) {
  assert(
    entrySource.includes(call) || semanticSource.includes(call),
    `extension.js 应注册 ${call}`
  );
}
assert(
  entrySource.includes('ZpteDiagnosticPipeline'),
  'extension.js 应挂接诊断管线（ZpteDiagnosticPipeline）'
);
assert(
  /createDiagnosticCollection|createOutputChannel/.test(
    fs.readFileSync(path.join(EXT_ROOT, 'providers', 'diagnostics.js'), 'utf8')
  ),
  'providers/diagnostics.js 应创建 DiagnosticCollection 与输出通道'
);

// 各 provider 模块文件存在且被入口引用
const PROVIDER_MODULES = [
  'common.js',
  'completion.js',
  'hover.js',
  'scanner.js',
  'semantic-tokens.js',
  'document-symbols.js',
  'folding-ranges.js',
  'diagnostics.js',
];
for (const moduleFile of PROVIDER_MODULES) {
  const modulePath = path.join(EXT_ROOT, 'providers', moduleFile);
  assert(fs.existsSync(modulePath), `缺少 providers/${moduleFile}`);
  assert(
    entrySource.includes(`./providers/${moduleFile.replace(/\.js$/, '')}`) ||
      moduleFile === 'common.js' ||
      moduleFile === 'scanner.js',
    `extension.js 应 require ./providers/${moduleFile.replace(/\.js$/, '')}（common/scanner 允许经其他模块间接引用）`
  );
}

/* ---------------- CHANGELOG / README ---------------- */

const changelog = fs.readFileSync(path.join(EXT_ROOT, 'CHANGELOG.md'), 'utf8');
assert(changelog.includes('## 0.3.0'), 'CHANGELOG.md 应包含 0.3.0 段落');
const readme = fs.readFileSync(path.join(EXT_ROOT, 'README.md'), 'utf8');
for (const keyword of ['zpte.phpPath', 'zpte.enginePath', '已知限制']) {
  assert(readme.includes(keyword), `README.md 应包含「${keyword}」说明`);
}

/* ---------------- node --check 语法检查 ---------------- */

const jsFiles = [path.join(EXT_ROOT, 'extension.js')];
for (const moduleFile of PROVIDER_MODULES) {
  jsFiles.push(path.join(EXT_ROOT, 'providers', moduleFile));
}
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`node --check 未通过：${path.relative(EXT_ROOT, file)}\n${error.stderr}`);
  }
}

/* ---------------- 输出结果 ---------------- */

console.log('ZPTE 扩展结构自检');
console.log(`  清单：${pkgPath}`);
console.log(`  版本：${pkg.version}`);
console.log(`  配置键：${actualConfigKeys.length} 个`);
console.log(`  语义 token 图例：${contributedTokenTypes.length} 类（${contributedTokenTypes.join('、')}）`);
console.log(`  语法检查：${jsFiles.length} 个文件（node --check）`);
console.log('');

if (errors.length === 0) {
  console.log('✓ 结构贡献点完整，图例与实现一致，providers 注册齐全。');
  process.exit(0);
}

console.log(`✗ 检测到 ${errors.length} 处结构问题：`);
for (const item of errors) {
  console.log(`  - ${item}`);
}
process.exit(1);
