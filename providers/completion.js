'use strict';

/**
 * 指令 / 过滤器 / is 测试补全（T3 L2，自 0.2.0 平移至 providers/completion.js）
 *
 * 补全按默认定界符设计（触发字符 `{ | 空格 / -`），自定义定界符下不感知，
 * 属 README 已知限制；定界符感知的着色由 semantic-tokens.js 负责。
 */

const vscode = require('vscode');
const common = require('./common');

const {
  DATA,
  IS_TYPE_ORDER,
  directiveMarkdown,
  filterMarkdown,
  isTypeMarkdown,
  getContext,
  replaceRange,
  placeholderFor,
} = common;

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
      item.documentation = common.filterMarkdown(filter);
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

module.exports = { ZpteCompletionProvider };
