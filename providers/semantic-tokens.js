'use strict';

/**
 * 语义 token 提供者（E2 定界符感知着色）
 *
 * 背景：引擎 v1.14.0 起逻辑/输出定界符可任意配置，而 TextMate grammar 是静态
 * 工件（VSCode 无公开 API 动态改写 grammar），只认默认组合。本 provider 在
 * 自定义定界符组合下按配置扫描文档，为 ZPTE 结构补充语义着色。
 *
 * 关键行为（官方语义高亮模型）：semantic tokens 叠加在 TextMate 之上——
 *   - 未被覆盖的区域（HTML 标签、CSS、指令体中的表达式等）保留 TextMate 配色；
 *   - 因此默认定界符组合时完全不启用本 provider（TextMate 已正确着色，减开销），
 *     由 SemanticTokensRegistration 在配置切换时动态注册/注销。
 *
 * 编码约束：SemanticTokensBuilder 的数字推送按 delta 编码，要求 token 严格按
 * 文档顺序产出——这里先把全部候选区间收集进数组，按起始偏移排序后再推送。
 *
 * 图例（TOKEN_TYPES）与 package.json contributes.semanticTokenTypes 严格一致，
 * 由 scripts/check-structure.mjs 静态校验；自定义类型（string 为标准类型）
 * 通过 contributes.semanticTokenScopes 映射到 grammar 的同名 TextMate scope，
 * 使任意主题都能回退取色。
 */

const vscode = require('vscode');
const {
  getDelimiters,
  scanZpte,
  collectLiteralRegions,
  insideRegions,
} = require('./scanner');

/**
 * token 类型图例（与 package.json contributes.semanticTokenTypes 严格一致）
 */
const TOKEN_TYPES = [
  'directive',
  'directiveClose',
  'output',
  'filter',
  'string',
  'comment-literal',
];

/** 类型名 → 图例下标 */
const TYPE_INDEX = new Map(TOKEN_TYPES.map((name, index) => [name, index]));

/** 引号字符串正则（含转义，覆盖单双引号） */
const STRING_PATTERN = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;

/**
 * 按区间逐行推送 token（多行 token 拆成每行一条，符合协议编码）
 * @param {vscode.SemanticTokensBuilder} builder 构建器
 * @param {vscode.TextDocument} document 文档
 * @param {number} startOffset 起始绝对偏移
 * @param {number} endOffset 结束绝对偏移
 * @param {number} typeIndex 图例下标
 * @returns {void}
 */
function pushSpan(builder, document, startOffset, endOffset, typeIndex) {
  const startPos = document.positionAt(startOffset);
  const endPos = document.positionAt(endOffset);
  for (let line = startPos.line; line <= endPos.line; line += 1) {
    const lineStartChar = line === startPos.line ? startPos.character : 0;
    const lineEndChar = line === endPos.line ? endPos.character : document.lineAt(line).text.length;
    if (lineEndChar > lineStartChar) {
      builder.push(line, lineStartChar, lineEndChar - lineStartChar, typeIndex, 0);
    }
  }
}

/**
 * 把「排除字符串字面量」的着色区间加入候选：字符串着 string，其余连续片段着指定类型
 * @param {Array<{start:number,end:number,type:string}>} spans 候选区间列表
 * @param {string} text 文档全文
 * @param {number} from 区间起始偏移
 * @param {number} to 区间结束偏移
 * @param {string} type 着色类型
 * @returns {void}
 */
function addExcludingStrings(spans, text, from, to, type) {
  if (to <= from) {
    return;
  }
  const region = text.slice(from, to);
  const holes = [];
  STRING_PATTERN.lastIndex = 0;
  let match = STRING_PATTERN.exec(region);
  while (match) {
    holes.push([match.index, match.index + match[0].length]);
    match = STRING_PATTERN.exec(region);
  }
  let cursor = 0;
  for (const [holeStart, holeEnd] of holes) {
    if (holeStart > cursor) {
      spans.push({ start: from + cursor, end: from + holeStart, type });
    }
    spans.push({ start: from + holeStart, end: from + holeEnd, type: 'string' });
    cursor = holeEnd;
  }
  if (cursor < region.length) {
    spans.push({ start: from + cursor, end: from + region.length, type });
  }
}

/**
 * 把区间内的引号字符串加入候选
 * @param {Array<{start:number,end:number,type:string}>} spans 候选区间列表
 * @param {string} text 文档全文
 * @param {number} from 区间起始偏移
 * @param {number} to 区间结束偏移
 * @returns {void}
 */
function addStrings(spans, text, from, to) {
  if (to <= from) {
    return;
  }
  const region = text.slice(from, to);
  STRING_PATTERN.lastIndex = 0;
  let match = STRING_PATTERN.exec(region);
  while (match) {
    spans.push({ start: from + match.index, end: from + match.index + match[0].length, type: 'string' });
    match = STRING_PATTERN.exec(region);
  }
}

/**
 * 解析输出体（按不在引号内的顶层 `|` 分段）并加入候选
 *
 * 首段为输出表达式（内部字符串单独着 string）；其余各段以过滤器名开头着
 * filter，过滤器名之后仅字符串着色。`|` 与 `:` 参数保持文本色（TextMate 兜底）。
 * @param {Array<{start:number,end:number,type:string}>} spans 候选区间列表
 * @param {string} text 文档全文
 * @param {{bodyStart:number,bodyEnd:number}} output 输出区间
 * @returns {void}
 */
function addOutputBody(spans, text, output) {
  const body = text.slice(output.bodyStart, output.bodyEnd);
  // 顶层分段：跟踪引号状态，记录每个分段在 body 内的起止
  const bounds = [];
  let inQuote = null;
  let segStart = 0;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (inQuote) {
      if (char === '\\') {
        i += 1; // 跳过转义字符
      } else if (char === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      inQuote = char;
    } else if (char === '|') {
      bounds.push([segStart, i]);
      segStart = i + 1;
    }
  }
  bounds.push([segStart, body.length]);

  for (let s = 0; s < bounds.length; s += 1) {
    const [from, to] = bounds[s];
    const absFrom = output.bodyStart + from;
    const absTo = output.bodyStart + to;
    if (s === 0) {
      // 值段：字符串之外的连续片段着 output
      addExcludingStrings(spans, text, absFrom, absTo, 'output');
      continue;
    }
    // 过滤器段：段首过滤器名着 filter
    const segText = body.slice(from, to);
    const nameMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(segText);
    if (nameMatch) {
      const nameStart = absFrom + nameMatch[0].length - nameMatch[1].length;
      spans.push({ start: nameStart, end: absFrom + nameMatch[0].length, type: 'filter' });
      addStrings(spans, text, absFrom + nameMatch[0].length, absTo);
    } else {
      addStrings(spans, text, absFrom, absTo);
    }
  }
}

/**
 * 语义 token 提供者
 */
class ZpteSemanticTokensProvider {
  constructor() {
    this._legend = new vscode.SemanticTokensLegend(TOKEN_TYPES, []);
  }

  /** 图例（注册时传给 VSCode） */
  get legend() {
    return this._legend;
  }

  /**
   * @param {vscode.TextDocument} document 文档
   * @returns {vscode.SemanticTokens} 全文档语义 token
   */
  provideDocumentSemanticTokens(document) {
    const delims = getDelimiters();
    // 双保险：默认组合直接返回空 token（TextMate 兜底），理论上有注册管理器把关
    if (delims.isDefault) {
      return new vscode.SemanticTokens(new Uint32Array(0));
    }
    const text = document.getText();
    const { tags, outputs, comments } = scanZpte(text, delims);
    const literalRegions = collectLiteralRegions(tags, text.length);

    /** @type {Array<{start:number,end:number,type:string}>} 候选区间（收集后统一排序） */
    const spans = [];

    // 1) 模板注释：整体着 comment-literal（编译期移除的内容）
    for (const comment of comments) {
      spans.push({ start: comment.start, end: comment.end, type: 'comment-literal' });
    }

    // 2) 逻辑标签：指令名（含闭合 /if）着 directive / directiveClose，参数区字符串着 string
    for (const tag of tags) {
      spans.push({
        start: tag.nameStart,
        end: tag.nameEnd,
        type: tag.isClose ? 'directiveClose' : 'directive',
      });
      addStrings(spans, text, tag.nameEnd, tag.end - delims.logicRight.length);
    }

    // 3) 输出：literal 保护区内的输出不着色（内容原样输出）
    for (const output of outputs) {
      if (insideRegions(output.start, literalRegions)) {
        continue;
      }
      addOutputBody(spans, text, output);
    }

    // 按 document 顺序推送（delta 编码要求非负增量）
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const builder = new vscode.SemanticTokensBuilder(this._legend);
    for (const span of spans) {
      pushSpan(builder, document, span.start, span.end, TYPE_INDEX.get(span.type));
    }
    return builder.build();
  }
}

/**
 * 语义 token 注册管理器：自定义定界符组合时注册 provider，默认组合时注销
 * （TextMate 兜底，减开销）。监听 zpte.delimiters 配置变化动态切换。
 */
class SemanticTokensRegistration {
  /**
   * @param {object} selector 文档选择器
   */
  constructor(selector) {
    this._selector = selector;
    this._disposable = null;
  }

  /**
   * 挂接到扩展上下文
   * @param {vscode.ExtensionContext} context 扩展上下文
   * @returns {void}
   */
  register(context) {
    const update = () => {
      const delims = getDelimiters();
      if (!delims.isDefault && !this._disposable) {
        const provider = new ZpteSemanticTokensProvider();
        this._disposable = vscode.languages.registerDocumentSemanticTokensProvider(
          this._selector,
          provider,
          provider.legend
        );
      } else if (delims.isDefault && this._disposable) {
        this._disposable.dispose();
        this._disposable = null;
      }
    };
    update();
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('zpte.delimiters')) {
          update();
        }
      })
    );
  }
}

module.exports = { TOKEN_TYPES, ZpteSemanticTokensProvider, SemanticTokensRegistration };
