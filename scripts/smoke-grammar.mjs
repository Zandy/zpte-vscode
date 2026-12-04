#!/usr/bin/env node
/**
 * TextMate 语法真分词冒烟（vscode-textmate 运行时）
 *
 * 验证三件事（栅栏展示上下文语义，与引擎 literalizeDisplayFences 对齐）：
 * 1. 栅栏内容行：不出现 directive/keyword 染色 scope（逐字纯文本）
 * 2. 栅栏外普通指令行：directive/keyword scope 正常在场
 * 3. 栅栏开/闭行：fence 规则 scope 在场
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

console.log(fail === 0 ? '\n语法冒烟：全部通过' : `\n语法冒烟：${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
