'use strict';

/**
 * 公共数据视图层（补全与悬停共享）
 *
 * 收敛两类内容，避免 provider 间复制粘贴：
 *   1. 数据映射表与常量：指令/过滤器/is 测试 Map、补全触发字符；
 *      全部来自 data/zpte.json（唯一数据源，漂移由 scripts/check-data.mjs 检测）。
 *   2. 语法区域判定与 Markdown 文档构造：getContext 判断光标处于指令体还是
 *      输出体，xxxMarkdown 生成悬停/补全用的中英双语文档。
 */

const vscode = require('vscode');
const DATA = require('../data/zpte.json');

/** 语言 id 与数据中的声明保持一致 */
const LANGUAGE_ID = DATA.languageId || 'zpte';

/**
 * 触发字符：
 *   {  → 进入 `<!--{` 指令体或 `{$var` 输出体
 *   |  → 过滤器
 *   空格 → `is ` 测试
 *   /  → 闭合标签
 *   -  → 连字符指令（break-case、else-when 等）的第二段
 *
 * 注意：触发字符按默认定界符设计，自定义定界符下不感知（README 已知限制）。
 */
const TRIGGER_CHARACTERS = ['{', '|', ' ', '/', '-'];

/** 指令表：名称 → 数据 */
const DIRECTIVE_MAP = new Map(DATA.directives.map((item) => [item.name, item]));
/** 过滤器表：名称 → 数据 */
const FILTER_MAP = new Map(DATA.filters.map((item) => [item.name, item]));
/** is 测试表：类型 → 数据 */
const IS_TYPE_MAP = new Map(DATA.isTypes.map((item) => [item.type, item]));

/** is 测试类型的展示顺序 */
const IS_TYPE_ORDER = new Map(DATA.isTypes.map((item, index) => [item.type, index]));

/**
 * 转义 Markdown 行内代码中的反引号
 * @param {string} text 原始文本
 * @returns {string} 可安全放入反引号代码段的内容
 */
function inlineCode(text) {
  return String(text).replace(/`/g, '\\`');
}

/**
 * 生成「来源」说明
 * @param {string|null} plugin 插件基名；null 表示内置
 * @param {'directive'|'filter'} kind 条目类别
 * @returns {string} 中文来源说明
 */
function sourceLabel(plugin, kind) {
  if (!plugin) {
    return kind === 'filter' ? '内置过滤器（plugins/filters.php）' : '内置指令（Template.php）';
  }
  return `按需插件（plugins/${plugin}.php）`;
}

/**
 * 指令悬停 / 补全文档
 * @param {object} item 指令数据
 * @returns {vscode.MarkdownString} Markdown 文档
 */
function directiveMarkdown(item) {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`### 指令 \`${inlineCode(item.name)}\`\n\n`);
  md.appendMarkdown(`**中文**　${item.desc.zh}\n\n`);
  md.appendMarkdown(`**English**　${item.desc.en}\n\n`);
  md.appendMarkdown(`**语法**　\`${inlineCode(item.syntax)}\`\n\n`);
  if (item.args) {
    md.appendMarkdown(`**参数**　\`${inlineCode(item.args)}\`\n\n`);
  }
  md.appendMarkdown(`**来源**　${sourceLabel(item.plugin, 'directive')}\n\n`);
  md.appendCodeblock(item.sample, 'html');
  return md;
}

/**
 * 过滤器悬停 / 补全文档
 * @param {object} item 过滤器数据
 * @returns {vscode.MarkdownString} Markdown 文档
 */
function filterMarkdown(item) {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`### 过滤器 \`${inlineCode(item.name)}\`\n\n`);
  md.appendMarkdown(`**中文**　${item.desc.zh}\n\n`);
  md.appendMarkdown(`**English**　${item.desc.en}\n\n`);
  md.appendMarkdown(
    `**参数**　${item.args ? `\`${inlineCode(item.args)}\`` : '无参数'}\n\n`
  );
  md.appendMarkdown(`**来源**　${sourceLabel(item.plugin, 'filter')}\n\n`);
  md.appendCodeblock(item.sample, 'html');
  return md;
}

/**
 * 推导 is 测试的否定形式 PHP 表达式
 * @param {object} item is 测试数据
 * @returns {string} 否定形式的 PHP 表达式
 */
function negatedPhp(item) {
  if (item.type === 'null') {
    return '$var !== null';
  }
  return `!${item.php}`;
}

/**
 * is 测试类型悬停 / 补全文档
 * @param {object} item is 测试数据
 * @returns {vscode.MarkdownString} Markdown 文档
 */
function isTypeMarkdown(item) {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`### is 测试 \`${inlineCode(item.type)}\`\n\n`);
  md.appendMarkdown(`**中文**　${item.desc.zh}\n\n`);
  md.appendMarkdown(`**English**　${item.desc.en}\n\n`);
  md.appendMarkdown(`**等价 PHP**　\`${inlineCode(item.php)}\`\n\n`);
  md.appendMarkdown(`**否定形式**　\`$var is not ${inlineCode(item.type)}\` → \`${inlineCode(negatedPhp(item))}\`\n\n`);
  md.appendCodeblock(`<!--{if $var is ${item.type}}-->\n  …\n<!--{/if}-->`, 'html');
  return md;
}

/**
 * is 测试总览文档（悬停到关键字 is 时展示）
 * @returns {vscode.MarkdownString} Markdown 文档
 */
function isOverviewMarkdown() {
  const md = new vscode.MarkdownString();
  md.appendMarkdown('### is 测试\n\n');
  md.appendMarkdown(
    '`$var is <类型>` 在编译期重写为等价的 PHP 判断，运行时零开销；支持 `is not` 否定，' +
      '并可用 `and` / `&&` / `or` / `||` 链式连接（后续项可省略主语）。\n\n'
  );
  md.appendMarkdown(`**可用类型（${DATA.isTypes.length} 种）**\n\n`);
  for (const item of DATA.isTypes) {
    md.appendMarkdown(`- \`${inlineCode(item.type)}\` → \`${inlineCode(item.php)}\`　${item.desc.zh}\n`);
  }
  md.appendMarkdown('\n');
  md.appendCodeblock('<!--{if $items is array and is not empty}-->\n  …\n<!--{/if}-->', 'html');
  return md;
}

/**
 * 解析光标所处的语法区域（按默认定界符回看，供补全 / 悬停使用）
 * @param {vscode.TextDocument} document 文档
 * @param {vscode.Position} position 光标位置
 * @returns {{kind:string, bodyStart?:number, body?:string}} 区域描述
 */
function getContext(document, position) {
  const offset = document.offsetAt(position);
  const text = document.getText();
  // 只回看有限长度，避免大文件每次全量扫描
  const scanFrom = Math.max(0, offset - 4000);
  const before = text.slice(scanFrom, offset);

  const logicOpenTag = DATA.delimiters.logic[0];
  const logicCloseTag = DATA.delimiters.logic[1];
  const logicOpen = before.lastIndexOf(logicOpenTag);
  const logicClose = before.lastIndexOf(logicCloseTag);

  if (logicOpen !== -1 && (logicClose === -1 || logicClose < logicOpen)) {
    let bodyStart = scanFrom + logicOpen + logicOpenTag.length;
    // 空白控制修饰符：<!--{-if $a}-->
    if (text.startsWith('-', bodyStart)) {
      bodyStart += 1;
    }
    const body = text.slice(bodyStart, offset);
    if (body.startsWith('*')) {
      return { kind: 'comment' };
    }
    return { kind: 'logic', bodyStart, body };
  }

  // 输出体按行判断：花括号输出不会跨行，按行扫描可避免误吞 CSS 的 {prop:value}
  const lineText = document.lineAt(position.line).text;
  const lineOffset = position.character;
  const outputOpen = lineText.lastIndexOf(DATA.delimiters.output[0], lineOffset);
  const outputClose = lineText.lastIndexOf(DATA.delimiters.output[1], lineOffset);
  if (outputOpen !== -1 && (outputClose === -1 || outputClose < outputOpen)) {
    const lineStartOffset = document.offsetAt(new vscode.Position(position.line, 0));
    const bodyStart = lineStartOffset + outputOpen + 1;
    return { kind: 'output', bodyStart, body: text.slice(bodyStart, offset) };
  }

  return { kind: 'none' };
}

/**
 * 由绝对偏移与光标位置构造替换范围
 * @param {vscode.TextDocument} document 文档
 * @param {number} startOffset 名称起始的绝对偏移
 * @param {vscode.Position} position 光标位置
 * @returns {vscode.Range} 替换范围
 */
function replaceRange(document, startOffset, position) {
  return new vscode.Range(document.positionAt(startOffset), position);
}

/**
 * 把参数说明裁剪为适合补全占位的短文本
 * @param {string} args 数据中的参数说明
 * @returns {string} 占位文本（空串表示不插入参数）
 */
function placeholderFor(args) {
  if (!args) return '';
  const cut = args.split(/[（(]/)[0].trim();
  return cut.length > 0 && cut.length <= 30 ? cut : '';
}

module.exports = {
  DATA,
  LANGUAGE_ID,
  TRIGGER_CHARACTERS,
  DIRECTIVE_MAP,
  FILTER_MAP,
  IS_TYPE_MAP,
  IS_TYPE_ORDER,
  inlineCode,
  sourceLabel,
  directiveMarkdown,
  filterMarkdown,
  isTypeMarkdown,
  isOverviewMarkdown,
  negatedPhp,
  getContext,
  replaceRange,
  placeholderFor,
};
