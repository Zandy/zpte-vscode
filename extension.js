'use strict';

/**
 * ZPTE 模板语言 IDE 支持（T3 工具链 L2 层）
 *
 * 提供两项语言能力：
 *   1. 补全（CompletionItemProvider）
 *      - `<!--{` 之后补全指令名（含 /if 等闭合标签、带参数占位）
 *      - `{$var|` 之后补全过滤器（内置 22 个 + 按需插件过滤器）
 *      - `is ` 之后补全 11 种 is 测试类型（含 is not 提示）
 *   2. 悬停文档（HoverProvider）
 *      - 悬停指令名 / `|过滤器` / is 测试类型时展示 Markdown 文档
 *
 * 全部清单来自 data/zpte.json（唯一数据源，漂移由 scripts/check-data.mjs 检测），
 * 运行时不依赖 VSCode API 之外的任何第三方包。
 */

const vscode = require('vscode');
const DATA = require('./data/zpte.json');

/** 语言 id 与数据中的声明保持一致 */
const LANGUAGE_ID = DATA.languageId || 'zpte';

/**
 * 触发字符：
 *   {  → 进入 `<!--{` 指令体或 `{$var` 输出体
 *   |  → 过滤器
 *   空格 → `is ` 测试
 *   /  → 闭合标签
 *   -  → 连字符指令（break-case、else-when 等）的第二段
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
 * 解析光标所处的语法区域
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

/**
 * 补全提供者
 */
class ZpteCompletionProvider {
  /**
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @returns {vscode.CompletionItem[]} 补全项
   */
  provideCompletionItems(document, position) {
    const context = getContext(document, position);
    if (context.kind === 'logic') {
      const isItems = this.getIsTypeItems(position, context.body);
      if (isItems.length > 0) {
        return isItems;
      }
      return this.getDirectiveItems(document, position, context.body, context.bodyStart);
    }
    if (context.kind === 'output') {
      return this.getFilterItems(document, position, context.body, context.bodyStart);
    }
    return [];
  }

  /**
   * 指令名补全（含闭合标签）
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @param {string} body 指令体（从标签左定界符之后到光标）
   * @param {number} bodyStart 指令体起始偏移
   * @returns {vscode.CompletionItem[]} 补全项
   */
  getDirectiveItems(document, position, body, bodyStart) {
    // 指令体仍是「空白 + 名称（可只输入 /）」时才补全，避免覆盖已写好的参数
    const match = /^(\s*)(\/|[A-Za-z][A-Za-z0-9_-]*|\/[A-Za-z][A-Za-z0-9_-]*)?$/.exec(body);
    if (!match) {
      return [];
    }
    const nameStart = bodyStart + match[1].length;
    const range = replaceRange(document, nameStart, position);

    const items = [];
    for (const directive of DATA.directives) {
      const item = new vscode.CompletionItem(directive.name, vscode.CompletionItemKind.Keyword);
      item.range = range;
      item.filterText = directive.name;
      item.detail = directive.args ? `指令 · ${directive.args}` : '指令';
      item.documentation = directiveMarkdown(directive);
      const placeholder = placeholderFor(directive.args);
      if (placeholder) {
        const snippet = new vscode.SnippetString();
        snippet.appendText(`${directive.name} `);
        snippet.appendPlaceholder(placeholder);
        item.insertText = snippet;
      } else {
        item.insertText = directive.name;
      }
      // 开启项优先，闭合标签排在后面；同一分组按名称排序
      item.sortText = `${directive.name.startsWith('/') ? '1' : '0'}${directive.name}`;
      items.push(item);
    }
    return items;
  }

  /**
   * is 测试类型补全
   * @param {vscode.Position} position 光标位置
   * @param {string} body 指令体
   * @returns {vscode.CompletionItem[]} 补全项（不匹配时为空数组）
   */
  getIsTypeItems(position, body) {
    const match = /(?:^|\s)is\s+(?:not\s+)?([A-Za-z]*)$/.exec(body);
    if (!match) {
      return [];
    }
    const typed = match[1];
    const range = new vscode.Range(position.translate(0, -typed.length), position);

    const items = [];
    for (const isType of DATA.isTypes) {
      const item = new vscode.CompletionItem(isType.type, vscode.CompletionItemKind.EnumMember);
      item.range = range;
      item.filterText = isType.type;
      item.detail = `is ${isType.type} → ${isType.php}`;
      item.documentation = isTypeMarkdown(isType);
      item.insertText = isType.type;
      item.sortText = String(IS_TYPE_ORDER.get(isType.type)).padStart(2, '0');
      items.push(item);
    }
    // 未输入类型时提示 is not 否定写法
    if (typed === '') {
      const notItem = new vscode.CompletionItem('not', vscode.CompletionItemKind.Keyword);
      notItem.range = range;
      notItem.filterText = 'not';
      notItem.detail = '否定形式：is not empty / is not null …';
      notItem.documentation = new vscode.MarkdownString(
        '在 `is` 之后插入 `not` 表示否定测试，例如 `$var is not empty`。'
      );
      const snippet = new vscode.SnippetString();
      snippet.appendText('not ');
      notItem.insertText = snippet;
      notItem.sortText = 'zz';
      items.push(notItem);
    }
    return items;
  }

  /**
   * 过滤器补全（`|` 之后）
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @param {string} body 输出体
   * @param {number} bodyStart 输出体起始偏移
   * @returns {vscode.CompletionItem[]} 补全项
   */
  getFilterItems(document, position, body, bodyStart) {
    const match = /\|([A-Za-z_][A-Za-z0-9_]*)?$/.exec(body);
    if (!match) {
      return [];
    }
    const pipeOffset = bodyStart + match.index;
    const range = new vscode.Range(document.positionAt(pipeOffset + 1), position);

    const items = [];
    for (const filter of DATA.filters) {
      const item = new vscode.CompletionItem(filter.name, vscode.CompletionItemKind.Function);
      item.range = range;
      item.filterText = filter.name;
      item.detail = filter.args
        ? `过滤器 · 参数 ${filter.args}${filter.plugin ? ` · ${filter.plugin}.php` : ''}`
        : `过滤器 · 无参数${filter.plugin ? ` · ${filter.plugin}.php` : ''}`;
      item.documentation = filterMarkdown(filter);
      const placeholder = filter.args;
      if (placeholder && placeholder.length <= 30) {
        const snippet = new vscode.SnippetString();
        snippet.appendText(`${filter.name}:`);
        snippet.appendPlaceholder(placeholder);
        item.insertText = snippet;
      } else {
        item.insertText = filter.name;
      }
      item.sortText = `${filter.plugin ? '1' : '0'}${filter.name}`;
      items.push(item);
    }
    return items;
  }
}

/**
 * 悬停提供者
 */
class ZpteHoverProvider {
  /**
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @returns {vscode.Hover|undefined} 悬停内容
   */
  provideHover(document, position) {
    const details = this.findToken(document, position);
    if (!details) {
      return undefined;
    }
    const { token, start, end, kind, prevText } = details;

    // 1) is 关键字总览
    if (token.toLowerCase() === 'is' && kind === 'logic') {
      return new vscode.Hover(isOverviewMarkdown(), new vscode.Range(start, end));
    }

    // 2) is 测试类型：`is <type>` / `is not <type>`
    if (kind === 'logic' && /\bis\s+(?:not\s+)?$/i.test(prevText)) {
      const isType = IS_TYPE_MAP.get(token);
      if (isType) {
        return new vscode.Hover(isTypeMarkdown(isType), new vscode.Range(start, end));
      }
    }

    // 3) 过滤器：`|name`
    if (prevText.endsWith('|')) {
      const filter = FILTER_MAP.get(token);
      if (filter) {
        return new vscode.Hover(filterMarkdown(filter), new vscode.Range(start, end));
      }
    }

    // 4) 指令名（含闭合标签 /if）
    if (kind === 'logic') {
      const directive = DIRECTIVE_MAP.get(token);
      if (directive) {
        return new vscode.Hover(directiveMarkdown(directive), new vscode.Range(start, end));
      }
    }

    return undefined;
  }

  /**
   * 定位光标下的名称 token
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @returns {{token:string,start:vscode.Position,end:vscode.Position,kind:string,prevText:string}|null} 名称信息
   */
  findToken(document, position) {
    const context = getContext(document, position);
    const kind = context.kind;
    if (kind !== 'logic' && kind !== 'output') {
      return null;
    }
    const text = document.getText();
    const offset = document.offsetAt(position);
    const isWordChar = (char) => /[A-Za-z0-9_-]/.test(char || '');

    let start = offset;
    let end = offset;
    // 光标正停在闭合标签的 `/` 上：`<!--{/if}` 的 `/` 属于名称
    if (text[offset] === '/' && isWordChar(text[offset + 1])) {
      end = offset + 1;
    }
    while (start > 0 && isWordChar(text[start - 1])) {
      start -= 1;
    }
    while (end < text.length && isWordChar(text[end])) {
      end += 1;
    }
    if (start === end) {
      return null;
    }
    // 闭合标签：`<!--{/if}` 的 `/` 属于名称
    if (text[start - 1] === '/') {
      start -= 1;
    }
    const token = text.slice(start, end);
    const prevText = text.slice(Math.max(0, start - 24), start);
    return {
      token,
      start: document.positionAt(start),
      end: document.positionAt(end),
      kind,
      prevText,
    };
  }
}

/**
 * 扩展激活入口
 * @param {vscode.ExtensionContext} context 扩展上下文
 */
function activate(context) {
  const selector = { language: LANGUAGE_ID };
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      selector,
      new ZpteCompletionProvider(),
      ...TRIGGER_CHARACTERS
    ),
    vscode.languages.registerHoverProvider(selector, new ZpteHoverProvider())
  );
}

/**
 * 扩展停用入口（无需清理）
 */
function deactivate() {}

module.exports = { activate, deactivate };
