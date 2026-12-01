'use strict';

/**
 * 代码折叠提供者（E5，FoldingRangeProvider）
 *
 * 按配置定界符扫描文档，产出三类折叠区间：
 *   1. 已配对块指令的起止行（if/loop/…/literal 等，literal 即保护区）→ Region；
 *   2. 跨行的模板注释（<!--{* … *}-->）→ Comment；
 *   3. 起止在同一行的块不折叠（单行无折叠意义）。
 *
 * 仅注册给 zpte 语言，与 TextMate 缩进折叠互补（kind=Region 的显式区间
 * 优先于基于缩进的启发式折叠）。
 */

const vscode = require('vscode');
const { getDelimiters, scanZpte, pairBlocks } = require('./scanner');

/**
 * 折叠提供者
 */
class ZpteFoldingRangeProvider {
  /**
   * @param {vscode.TextDocument} document 文档
   * @returns {vscode.FoldingRange[]} 折叠区间列表
   */
  provideFoldingRanges(document) {
    const delims = getDelimiters();
    const text = document.getText();
    const { tags, comments } = scanZpte(text, delims);
    const roots = pairBlocks(tags);
    const ranges = [];

    /**
     * 绝对偏移 → 行号
     * @param {number} offset 偏移
     * @returns {number} 行号
     */
    const lineAt = (offset) => document.positionAt(offset).line;

    /**
     * 收集块节点：起止行不同才折叠（单行不折叠）
     * @param {Array} nodes pairBlocks 产出的块节点列表
     * @returns {void}
     */
    const collect = (nodes) => {
      for (const node of nodes) {
        const startLine = lineAt(node.open.start);
        const endLine = lineAt(node.close.end - 1); // 闭合标签尾字符所在行
        if (endLine > startLine) {
          ranges.push(new vscode.FoldingRange(startLine, endLine, vscode.FoldingRangeKind.Region));
        }
        collect(node.children);
      }
    };
    collect(roots);

    // 跨行模板注释按注释折叠
    for (const comment of comments) {
      const startLine = lineAt(comment.start);
      const endLine = lineAt(comment.end - 1);
      if (endLine > startLine) {
        ranges.push(new vscode.FoldingRange(startLine, endLine, vscode.FoldingRangeKind.Comment));
      }
    }

    return ranges;
  }
}

module.exports = { ZpteFoldingRangeProvider };
