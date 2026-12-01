'use strict';

/**
 * 悬停文档（T3 L2，自 0.2.0 平移至 providers/hover.js）
 *
 * 悬停指令名 / `|过滤器` / is 测试类型 / `is` 关键字时展示中英双语文档。
 * 区域判定沿用 common.getContext（默认定界符），自定义定界符下不感知，
 * 属 README 已知限制。
 */

const vscode = require('vscode');
const common = require('./common');

const {
  DIRECTIVE_MAP,
  FILTER_MAP,
  directiveMarkdown,
  filterMarkdown,
  isTypeMarkdown,
  isOverviewMarkdown,
  getContext,
} = common;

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
      const isType = common.IS_TYPE_MAP.get(token);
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

module.exports = { ZpteHoverProvider };
