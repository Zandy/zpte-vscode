#!/usr/bin/env node
/**
 * TextMate 语法真分词冒烟（vscode-textmate 运行时）+ 片段/文档机械校验
 *
 * 验证四类内容：
 * 1. 栅栏展示上下文语义（与引擎 literalizeDisplayFences 对齐）：
 *    栅栏内容行不染色、栅栏外指令正常染色、栅栏开闭行 fence scope 在场；
 * 2. 新增指令关键字（props / for-else / break / continue）与裸 defer 属性染色；
 * 3. 片段 JSON 合法且指令词汇与内置 server/data/zpte.json 对齐
 *    （macro / block-parent 为 name="…" 合法形态，新增 props/组件 cache/组件 defer）；
 * 4. README/CHANGELOG 关键口径机械校验（CSP、片段数、安装版本示例、非流式说明）。
 *
 * 状态链式传递（fence begin/end 跨行区域依赖 ruleStack）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import vscodeTextmate from 'vscode-textmate';
import vscodeOniguruma from 'vscode-oniguruma';

const { Registry, parseRawGrammar } = vscodeTextmate;
const { loadWASM, OnigScanner, OnigString } = vscodeOniguruma;
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const onigMain = require.resolve('vscode-oniguruma/release/main.js');
const wasmPath = path.join(path.dirname(onigMain), 'onig.wasm');
await loadWASM(fs.readFileSync(wasmPath).buffer);

const registry = new Registry({
  onigLib: Promise.resolve({
    createOnigScanner: (sources) => new OnigScanner(sources),
    createOnigString: (str) => new OnigString(str),
  }),
  loadGrammar: async (scope) => {
    if (scope === 'text.html.zpte') {
      return parseRawGrammar(
        fs.readFileSync(path.join(ROOT, 'syntaxes/zpte.tmLanguage.json'), 'utf8'),
        'zpte.tmLanguage.json',
      );
    }
    return null;
  },
});

const grammar = await registry.loadGrammar('text.html.zpte');
if (!grammar) {
  console.error('语法加载失败');
  process.exit(1);
}

/** 逐行分词（状态链式），返回 {text, scopes[]} 数组 */
function tokenizeAll(lines) {
  let ruleStack = null;
  const out = [];
  for (const line of lines) {
    const r = grammar.tokenizeLine(line, ruleStack);
    ruleStack = r.ruleStack;
    out.push({
      text: line,
      tokens: r.tokens.map((t) => ({
        text: line.slice(t.startIndex, t.endIndex),
        scopes: t.scopes,
      })),
    });
  }
  return out;
}

/** 该行 token 是否含匹配断言的 scope 片段 */
const hasScope = (line, frag) =>
  line.tokens.some((t) => t.scopes.some((s) => s.includes(frag)));

/** 该行是否存在文本精确匹配且带目标 scope 片段的 token */
const hasTokenScope = (line, text, frag) =>
  line.tokens.some(
    (t) => t.text.trim() === text && t.scopes.some((s) => s.includes(frag))
  );

let fail = 0;
const check = (ok, label) => {
  console.log((ok ? '✓ ' : '✗ ') + label);
  if (!ok) fail++;
};

// ── 场景：栅栏包裹指令（状态链式三行）──
const fenceLines = tokenizeAll([
  'P',
  '```',
  '<!--{if $x}-->X',
  '```',
  '<!--{if $y}-->Y<!--{/if}-->',
]);

const fenceContent = fenceLines[2];
check(
  !hasScope(fenceContent, 'meta.embedded') &&
    !hasScope(fenceContent, 'punctuation.definition.tag'),
  '栅栏内容行零染色（无指令 punctuation/meta.embedded scope）',
);

const outsideDirective = fenceLines[4];
check(
  hasScope(outsideDirective, 'meta.embedded.block') &&
    hasScope(outsideDirective, 'punctuation.definition.tag.begin'),
  '栅栏外指令行正常染色（meta.embedded + punctuation）',
);

check(
  hasScope(fenceLines[1], 'zpte-fence') || hasScope(fenceLines[1], 'comment'),
  '栅栏开行 fence scope 在场',
);

// ── 场景：~~~ 波浪栅栏（同语义）──
const tildeLines = tokenizeAll(['Q', '~~~', '<!--{if $x}-->未闭合示例']);
check(
  !hasScope(tildeLines[2], 'meta.embedded') &&
    !hasScope(tildeLines[2], 'punctuation.definition.tag'),
  '波浪栅栏内容行零染色（未闭合容错）',
);

// ── 对照：普通指令行（非栅栏语境）──
const plain = tokenizeAll(['<!--{if $a}-->A<!--{else}-->B<!--{/if}-->']);
check(
  hasScope(plain[0], 'meta.embedded.block'),
  '对照：非栅栏语境指令正常染色',
);

// ── 对照：输出标签 ──
const outLine = tokenizeAll(['{$name}']);
check(
  outLine[0].tokens.length > 0 &&
    JSON.stringify(outLine[0].tokens.map((t) => t.scopes)) !==
    JSON.stringify([['source.zpte']]),
  '对照：输出标签有结构 scope（非整行裸文本）',
);

// ── 场景：新增指令关键字与裸 defer 属性 ──
const propsLine = tokenizeAll(['<!--{props title="默认" count:int="0" id:required}-->'])[0];
check(
  hasTokenScope(propsLine, 'props', 'keyword.control.zpte'),
  'props 指令名染色为 keyword.control',
);

const forElseLines = tokenizeAll(['<!--{for $i = 0; $i < $n; $i++}-->X<!--{for-else}-->E<!--{/for}-->']);
check(
  hasTokenScope(forElseLines[0], 'for-else', 'keyword.control.zpte'),
  'for-else 指令名染色为 keyword.control',
);

const breakLine = tokenizeAll(['<!--{loop $rows as $row}--><!--{break}--><!--{continue}--><!--{/loop}-->'])[0];
check(
  hasTokenScope(breakLine, 'break', 'keyword.control.zpte'),
  'break 指令染色为 keyword.control',
);
check(
  hasTokenScope(breakLine, 'continue', 'keyword.control.zpte'),
  'continue 指令染色为 keyword.control',
);

const bareDeferLine = tokenizeAll(['<!--{component name="slow.htm" defer}-->X<!--{/component}-->'])[0];
check(
  hasTokenScope(bareDeferLine, 'defer', 'entity.other.attribute-name.zpte'),
  '裸 defer 属性染色为 entity.other.attribute-name',
);

const valueDeferLine = tokenizeAll(['<!--{component name="slow.htm" defer="append"}-->X<!--{/component}-->'])[0];
check(
  hasTokenScope(valueDeferLine, 'defer', 'entity.other.attribute-name.zpte'),
  'defer="append" 属性键染色保持正常',
);

// 裸 defer 严格边界反例：属性路径 / 变量成员 / data- 前缀不得误染
const hasDeferAttr = (line) =>
  line.tokens.some(
    (t) =>
      t.text.includes('defer') &&
      t.scopes.some((s) => s.includes('entity.other.attribute-name'))
  );
const outputDotDefer = tokenizeAll(['{$row.defer}'])[0];
check(!hasDeferAttr(outputDotDefer), '反例：{$row.defer} 不染色为属性');

const directiveDotDefer = tokenizeAll(['<!--{if $row.defer}-->x<!--{/if}-->'])[0];
check(!hasDeferAttr(directiveDotDefer), '反例：<!--{if $row.defer}--> 不染色为属性');

const dataDeferLine = tokenizeAll(['<!--{component name="x" data-defer}-->X<!--{/component}-->'])[0];
check(!hasDeferAttr(dataDeferLine), '反例：data-defer 不误染 defer 属性');

// ── 片段 JSON 合法性与指令词汇对齐（data 唯一来源：内置 server 工件）──
const snippetsPath = path.join(ROOT, 'snippets/zpte.json');
let snippets = null;
try {
  snippets = JSON.parse(fs.readFileSync(snippetsPath, 'utf8'));
  check(snippets && typeof snippets === 'object' && !Array.isArray(snippets), '片段 JSON 可解析且为对象');
} catch (error) {
  check(false, `片段 JSON 可解析（实际失败：${error.message}）`);
}

if (snippets) {
  const dataPath = path.join(ROOT, 'server/data/zpte.json');
  let directiveNames = new Set();
  try {
    const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    directiveNames = new Set((data.directives || []).map((item) => item.name));
  } catch (error) {
    check(false, `内置 server 语言数据可解析（${dataPath}：${error.message}）`);
  }

  const entries = Object.entries(snippets);
  check(entries.length > 0, '片段清单非空');

  const prefixes = new Set();
  for (const [name, snippet] of entries) {
    const body = Array.isArray(snippet?.body) ? snippet.body.join('\n') : snippet?.body;
    check(typeof snippet?.prefix === 'string' && snippet.prefix.startsWith('zpte-'), `片段 ${name} 应有 zpte- 前缀`);
    check(typeof snippet?.description === 'string' && snippet.description.length > 0, `片段 ${name} 应有中文 description`);
    check(typeof body === 'string' && body.length > 0, `片段 ${name} 应有非空 body`);
    check(!prefixes.has(snippet?.prefix), `片段前缀 ${snippet?.prefix} 不应重复`);
    prefixes.add(snippet?.prefix);
    if (typeof body !== 'string') continue;
    // 逐处检查 <!--{...} 指令形态：模板注释 <!--{* 允许，其余必须是合法指令名
    let cursor = body.indexOf('<!--{');
    while (cursor !== -1) {
      const rest = body.slice(cursor + 5);
      if (rest.startsWith('*')) {
        cursor = body.indexOf('<!--{', cursor + 4);
        continue;
      }
      const match = rest.match(/^\s*(\/)?([A-Za-z_][A-Za-z0-9_-]*)/);
      if (!match) {
        check(false, `片段 ${name} 的指令形态非法：<!--{${rest.slice(0, 16)}…`);
      } else {
        const directive = (match[1] || '') + match[2];
        check(
          directiveNames.has(directive) || directiveNames.has('/' + directive),
          `片段 ${name} 指令 ${directive} 在内置语言数据中存在`,
        );
      }
      cursor = body.indexOf('<!--{', cursor + 4);
    }
  }

  const findByPrefix = (prefix) => entries.find(([, item]) => item.prefix === prefix);
  const macroSnippet = snippets.macro;
  const macroBody = macroSnippet ? (Array.isArray(macroSnippet.body) ? macroSnippet.body.join('\n') : macroSnippet.body) : '';
  check(macroBody.includes('macro name="'), 'macro 片段使用 name="…" 合法定义形态');
  check(macroBody.includes('call name="'), 'macro 片段使用 call name="…" 合法调用形态');
  const blockParentSnippet = snippets['block-parent'];
  const blockParentBody = blockParentSnippet
    ? Array.isArray(blockParentSnippet.body)
      ? blockParentSnippet.body.join('\n')
      : blockParentSnippet.body
    : '';
  check(blockParentBody.includes('block name="'), 'block-parent 片段使用 block name="…" 合法形态');

  check(Boolean(findByPrefix('zpte-props')), '存在 props 片段（zpte-props）');
  const cacheSnippet = findByPrefix('zpte-componentcache');
  const cacheBody = cacheSnippet
    ? Array.isArray(cacheSnippet[1].body)
      ? cacheSnippet[1].body.join('\n')
      : cacheSnippet[1].body
    : '';
  check(
    Boolean(cacheSnippet) && cacheBody.includes('component') && cacheBody.includes('cache="') && cacheBody.includes('cache-tags="'),
    '存在组件 cache 片段（component + cache/cache-tags）',
  );
  const deferSnippet = findByPrefix('zpte-componentdefer');
  const deferBody = deferSnippet
    ? Array.isArray(deferSnippet[1].body)
      ? deferSnippet[1].body.join('\n')
      : deferSnippet[1].body
    : '';
  check(
    Boolean(deferSnippet) && deferBody.includes('component') && /\bdefer\s*\}-->/.test(deferBody),
    '存在组件 defer 片段（裸 defer 合法形态）',
  );

  // ── README/CHANGELOG 机械校验 ──
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');

  const vsixVersions = [...readme.matchAll(/zpte-templates-(\d+\.\d+\.\d+)\.vsix/g)].map(
    (match) => match[1],
  );
  check(
    vsixVersions.length >= 2 && vsixVersions.every((v) => v === pkg.version),
    `README 全部安装示例版本应与 package.json 一致（${pkg.version}；实际：${JSON.stringify(vsixVersions)}）`,
  );
  check(
    !readme.includes('commentLiteral') &&
      (readme.match(/comment-literal/g) || []).length >= 2,
    'README semanticTokens legend 应为 server 实发 comment-literal（无 commentLiteral）',
  );
  check(
    (readme.match(/enableScripts:\s*true/g) || []).length >= 2 && !/enableScripts:\s*false/.test(readme),
    'README（中英）CSP/enableScripts 口径应为 enableScripts: true',
  );
  check(
    (readme.match(/script-src 'nonce-/g) || []).length >= 2 && !readme.includes("script-src 'none'"),
    'README（中英）CSP 口径应为 script-src \'nonce-…\'',
  );
  check(
    readme.includes('outString()') && readme.includes('Zpte::stream()') && readme.includes('非流式'),
    'README 注明预览为非流式 outString() 且不等同 Zpte::stream()',
  );
  check(
    readme.includes('defer') && /non-streaming/i.test(readme),
    'README（英）注明非流式与 defer/stream 口径',
  );
  check(
    readme.includes(`${entries.length} skeletons`) && readme.includes(`${entries.length} 个骨架`),
    `README 片段数与实际一致（${entries.length}）`,
  );
  check(
    readme.includes('plugins/builtin.php') && readme.includes('plugins/component-defer.php'),
    'README 注明预览按引擎目录存在性加载 builtin/component-defer 插件',
  );
  check(
    (readme.match(/shutdown/g) || []).length >= 2 &&
      readme.includes('tpl_defer_allow_script') &&
      (readme.match(/halt/g) || []).length >= 2,
    'README 注明 append shutdown 追加 / script 默认禁用 / event 非流式 halt',
  );
  // props/defer/片段同步在 0.7.0 引入，固定校验该历史版本段，避免后续版本定版时误报
  const changelogSection = changelog.split(/^## /m).find((part) => part.startsWith('0.7.0 ')) || '';
  check(
    changelogSection.includes('props') && changelogSection.includes('defer') && changelogSection.includes('片段'),
    'CHANGELOG 0.7.0 段记录 props/defer/片段同步',
  );
}

console.log(fail === 0 ? '\n语法冒烟：全部通过' : `\n语法冒烟：${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
