'use strict';

/**
 * 文档大纲提供者（E3，DocumentSymbolProvider）
 *
 * 扫描 block 配对结构产出层级大纲：
 *   - 顶层根符号为模板文件名（SymbolKind.File），便于固定显示当前模板；
 *   - 已配对块指令（if/loop/…/macro/block 等以 data/zpte.json 的 block:true 清单
 *     为准）按嵌套关系产出子符号；
 *   - 分支/子块标记（elseif/else/case/default/loop-else…）挂为所在块的子符号；
 *   - SymbolKind 按语义选择：条件块 Boolean、循环块 Array、switch Enum、
 *     case/default EnumMember、宏/PHP 块 Function/Method、literal String 等。
 *
 * 仅注册给 zpte 语言（.zpte 文档及用户手动关联到 zpte 的文件）。
 */

const vscode = require('vscode');
const { getDelimiters, scanZpte, pairBlocks } = require('./scanner');

/** 块指令 → SymbolKind（语义映射） */
const BLOCK_KINDS = {
  if: vscode.SymbolKind.Boolean,
  when: vscode.SymbolKind.Boolean,
  loop: vscode.SymbolKind.Array,
  foreach: vscode.SymbolKind.Array,
  for: vscode.SymbolKind.Array,
  'custom-loop': vscode.SymbolKind.Array,
  switch: vscode.SymbolKind.Enum,
  php: vscode.SymbolKind.Method,
  literal: vscode.SymbolKind.String,
  autoescape: vscode.SymbolKind.Package,
  cache: vscode.SymbolKind.Package,
  block: vscode.SymbolKind.Module,
  macro: vscode.SymbolKind.Function,
};

/** 分支/子块标记 → SymbolKind（语义映射） */
const MARKER_KINDS = {
  elseif: vscode.SymbolKind.Boolean,
  else: vscode.SymbolKind.Boolean,
  'else-when': vscode.SymbolKind.Boolean,
  'loop-else': vscode.SymbolKind.Null,
  'foreach-else': vscode.SymbolKind.Null,
  'for-else': vscode.SymbolKind.Null,
  case: vscode.SymbolKind.EnumMember,
  default: vscode.SymbolKind.EnumMember,
  'break-case': vscode.SymbolKind.EnumMember,
  'break-default': vscode.SymbolKind.EnumMember,
};

/** 详情截断长度（超长参数折行省略） */
const DETAIL_MAX = 80;

/**
 * 从标签参数区提取 name="…" 属性值（macro/block 等命名块）
 * @param {string} argsText 参数区文本
 * @returns {string} 属性值（无则空串）
 */
function extractNameAttribute(argsText) {
  const match = /\bname\s*=\s*"([^"]*)"/.exec(argsText);
  return match ? match[1] : '';
}

/**
 * 大纲提供者
 */
class ZpteDocumentSymbolProvider {
  /**
   * @param {vscode.TextDocument} document 文档
   * @returns {vscode.DocumentSymbol[]} 以模板名为根的符号树
   */
  provideDocumentSymbols(document) {
    const delims = getDelimiters();
    const text = document.getText();
    const { tags } = scanZpte(text, delims);
    const roots = pairBlocks(tags);

    // 根符号：模板文件名，范围覆盖全文档
    const fileName = document.uri.path.split('/').pop() || document.fileName;
    const rootRange = new vscode.Range(document.positionAt(0), document.positionAt(text.length));
    const rootSelection = new vscode.Range(
      document.positionAt(0),
      document.positionAt(Math.min(text.length, document.lineAt(0).text.length))
    );
    const root = new vscode.DocumentSymbol(
      fileName,
      'ZPTE 模板',
      vscode.SymbolKind.File,
      rootRange,
      rootSelection
    );

    /**
     * 构造标签符号的公共部分
     * @param {object} tag 逻辑标签
     * @param {vscode.SymbolKind} kind 符号种类
     * @param {string} detail 参数说明
     * @returns {vscode.DocumentSymbol} 符号
     */
    const buildSymbol = (tag, kind, detail) => {
      const range = new vscode.Range(document.positionAt(tag.start), document.positionAt(tag.end));
      const selection = new vscode.Range(document.positionAt(tag.nameStart), document.positionAt(tag.nameEnd));
      return new vscode.DocumentSymbol(tag.name, detail, kind, range, selection);
    };

    /**
     * 截断详情文本
     * @param {string} detail 原始参数
     * @returns {string} 详情
     */
    const trimDetail = (detail) => {
      const oneLine = detail.replace(/\s+/g, ' ').trim();
      return oneLine.length > DETAIL_MAX ? `${oneLine.slice(0, DETAIL_MAX)}…` : oneLine;
    };

    /**
     * 递归构造块符号
     * @param {object} node pairBlocks 产出的块节点
     * @returns {vscode.DocumentSymbol} 符号
     */
    const buildBlock = (node) => {
      const argsText = text.slice(node.open.nameEnd, node.close.end - delims.logicRight.length);
      const nameAttr = extractNameAttribute(argsText);
      // 命名块（macro/block）把 name 属性并进标签，便于大纲中区分同名块
      const label = nameAttr ? `${node.name}·${nameAttr}` : node.name;
      const symbol = buildSymbol(node.open, BLOCK_KINDS[node.name] || vscode.SymbolKind.Module, trimDetail(argsText));
      symbol.name = label;
      // 分支/子块标记作为子符号
      for (const marker of node.markers) {
        const markerArgs = text.slice(marker.nameEnd, marker.end - delims.logicRight.length);
        symbol.children.push(
          buildSymbol(marker, MARKER_KINDS[marker.name] || vscode.SymbolKind.Key, trimDetail(markerArgs))
        );
      }
      // 嵌套块
      for (const child of node.children) {
        symbol.children.push(buildBlock(child));
      }
      symbol.children.sort((a, b) => a.range.start.compareTo(b.range.start));
      return symbol;
    };

    root.children = roots.map(buildBlock);
    return [root];
  }
}

module.exports = { ZpteDocumentSymbolProvider };
