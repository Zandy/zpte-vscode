'use strict';

/**
 * ZPTE 文档扫描器（定界符感知，E2/E3/E5 共享底座）
 *
 * 引擎 v1.14.0 起逻辑/输出两组定界符均可任意配置（Template.php 的
 * ZANDY_TEMPLATE_DELIMITER_* 常量），TextMate grammar 是静态的只认默认组合，
 * 因此大纲、折叠、语义着色都基于本扫描器按配置定界符重新扫描。
 *
 * 扫描行为对齐引擎的消歧规则（docs/syntax.md「定界符配置」）：
 *   - 分离形态：logicLeft 与 varLeft 互不重叠，纯位置判定；
 *   - 同位形态：两者相同/互为前缀时输出形态优先（{$v}/{CONST}/{echo}…按输出，
 *     其余按逻辑标签）；
 *   - 包含形态：varLeft 候选落在 logicLeft 跨度内时跳过该候选。
 *
 * 已知取舍：逻辑标签体与输出体遇到右定界符首现即闭合（与 TextMate grammar
 * 的 begin/end 行为一致），字符串中包含右定界符的极端写法不做特殊处理。
 */

const vscode = require('vscode');
const DATA = require('../data/zpte.json');

/** 默认定界符（与 data/zpte.json、package.json 默认值、TextMate grammar 三方一致） */
const DEFAULT_DELIMITERS = {
  logicLeft: DATA.delimiters.logic[0],
  logicRight: DATA.delimiters.logic[1],
  varLeft: DATA.delimiters.output[0],
  varRight: DATA.delimiters.output[1],
};

/** 块指令清单：取自 data/zpte.json 的 block:true 条目（与引擎配对域对齐的超集，插件块在大纲中一并展示） */
const BLOCK_DIRECTIVES = new Set(
  DATA.directives.filter((item) => item.block === true).map((item) => item.name)
);

/** 闭合标签名 → 块家族（when 以 end-when 闭合，其余为 /名） */
const CLOSE_FAMILY = new Map(
  BLOCK_DIRECTIVES.values()
    .map((name) => [name === 'when' ? 'end-when' : `/${name}`, name])
);

/** 分支/子块标记指令：不参与配对，但作为父块的子节点入大纲 */
const MARKER_DIRECTIVES = new Set([
  'elseif',
  'else',
  'else-when',
  'loop-else',
  'foreach-else',
  'for-else',
  'case',
  'default',
  'break-case',
  'break-default',
]);

/**
 * 指令名正则：闭合标签（/if）或开启指令（loop-else、include_once 等连字符/下划线形态）
 */
const NAME_PATTERN = /^\/?[A-Za-z][A-Za-z0-9_-]*/;

/** 指令词汇表（data/zpte.json 唯一数据源）：逻辑标签首词不在表内则按文本处理 */
const DIRECTIVE_NAMES = new Set(DATA.directives.map((item) => item.name));

/**
 * 输出形态判定（宽松，对齐 grammar 的 lookahead：首字符须为 $/字母/下划线，
 * 且排除 CSS 的 {prop:value} 冒号形态）——用于分离形态的输出候选过滤
 * @param {string} body 定界符之间的候选体
 * @returns {boolean} 是否按输出处理
 */
function looksLikeOutput(body) {
  return /^[$_A-Za-z_]/.test(body) && !/^[a-z-]+\s*:/.test(body);
}

/**
 * 严格输出形态判定（同位形态消歧用，对齐引擎「输出形态识别」规则）：
 *   {$v} 变量输出 / {echo}/{time}/{now}/{date}/{LANG} 输出家族 /
 *   {CONST} 全大写常量。其余（if、loop、未知词）一律走逻辑标签或保持字面。
 * @param {string} body 定界符之间的候选体
 * @returns {boolean} 是否按输出处理
 */
function looksLikeOutputForm(body) {
  return (
    /^\$/.test(body) ||
    /^(?:echo|time|now|date|LANG)\b/.test(body) ||
    /^[A-Z][A-Z0-9_]*\b/.test(body)
  );
}

/**
 * 读取定界符配置并校验
 *
 * 任何一项配置为空串或非法（含 NUL/换行等不可用字符）时回退默认值，
 * 不抛错——保证扫描器在任何配置下都能工作。
 * @returns {{logicLeft:string,logicRight:string,varLeft:string,varRight:string,isDefault:boolean}} 定界符组
 */
function getDelimiters() {
  const config = vscode.workspace.getConfiguration('zpte');
  const delims = config.get('delimiters') || {};
  // 逐键读取：空串或含换行/NUL 等不可用字符时回退默认值
  const pick = (key, fallback) => {
    const value = delims[key];
    if (typeof value === 'string' && value.length > 0 && !/[\n\r\u0000]/.test(value)) {
      return value;
    }
    return fallback;
  };
  const resolved = {
    logicLeft: pick('logicLeft', DEFAULT_DELIMITERS.logicLeft),
    logicRight: pick('logicRight', DEFAULT_DELIMITERS.logicRight),
    varLeft: pick('varLeft', DEFAULT_DELIMITERS.varLeft),
    varRight: pick('varRight', DEFAULT_DELIMITERS.varRight),
  };
  resolved.isDefault =
    resolved.logicLeft === DEFAULT_DELIMITERS.logicLeft &&
    resolved.logicRight === DEFAULT_DELIMITERS.logicRight &&
    resolved.varLeft === DEFAULT_DELIMITERS.varLeft &&
    resolved.varRight === DEFAULT_DELIMITERS.varRight;
  return resolved;
}

/**
 * 按配置定界符扫描整篇文档
 * @param {string} text 文档全文
 * @param {{logicLeft:string,logicRight:string,varLeft:string,varRight:string}} delims 定界符组
 * @returns {{
 *   tags: Array<{start:number,end:number,nameStart:number,nameEnd:number,name:string,isClose:boolean}>,
 *   outputs: Array<{start:number,end:number,bodyStart:number,bodyEnd:number}>,
 *   comments: Array<{start:number,end:number}>
 * }} 逻辑标签 / 输出 / 模板注释（均为绝对偏移，含定界符）
 */
function scanZpte(text, delims) {
  const { logicLeft, logicRight, varLeft, varRight } = delims;
  const tags = [];
  const outputs = [];
  const comments = [];
  const len = text.length;

  let pos = 0;
  while (pos < len) {
    const lIdx = text.indexOf(logicLeft, pos);
    let vIdx = text.indexOf(varLeft, pos);
    // 包含形态：varLeft 候选落在 logicLeft 跨度内（如默认 <!--{ 与 {）→ 从逻辑左定界符之后重找
    if (vIdx !== -1 && lIdx !== -1 && vIdx > lIdx && vIdx < lIdx + logicLeft.length) {
      vIdx = text.indexOf(varLeft, lIdx + logicLeft.length);
    }
    if (lIdx === -1 && vIdx === -1) {
      break; // 后续再无结构候选
    }

    // 位置判定：更靠前者获胜；同位时严格输出形态优先（引擎消歧规则）
    let useLogic;
    if (lIdx === -1) {
      useLogic = false;
    } else if (vIdx === -1 || lIdx < vIdx) {
      useLogic = true;
    } else if (vIdx < lIdx) {
      useLogic = false;
    } else {
      useLogic = !looksLikeOutputForm(text.slice(vIdx + varLeft.length, Math.min(len, vIdx + varLeft.length + 64)));
    }

    if (!useLogic) {
      // 输出候选：过 CSS/形态守卫，右定界符首现即闭合
      const body = text.slice(vIdx + varLeft.length, Math.min(len, vIdx + varLeft.length + 64));
      if (!looksLikeOutput(body)) {
        pos = vIdx + 1; // 非输出形态（如 CSS 花括号）：跳过一个字符继续扫描
        continue;
      }
      const closeIdx = text.indexOf(varRight, vIdx + varLeft.length);
      if (closeIdx === -1) {
        break; // 未闭合：余下内容按纯文本处理
      }
      outputs.push({
        start: vIdx,
        end: closeIdx + varRight.length,
        bodyStart: vIdx + varLeft.length,
        bodyEnd: closeIdx,
      });
      pos = closeIdx + varRight.length;
      continue;
    }

    // 逻辑标签：右定界符缺失时余下内容不再产出结构
    const closeIdx = text.indexOf(logicRight, lIdx + logicLeft.length);
    if (closeIdx === -1) {
      break;
    }
    const tagEnd = closeIdx + logicRight.length;
    let bodyPos = lIdx + logicLeft.length;
    // 空白控制修饰符：前导 '-'（如 <!--{-if $a}-->）
    if (text[bodyPos] === '-') {
      bodyPos += 1;
    }
    // 模板注释：左定界符后紧跟 '*'（<!--{* ... *}-->）
    if (text[bodyPos] === '*') {
      comments.push({ start: lIdx, end: tagEnd });
      pos = tagEnd;
      continue;
    }
    // 指令名：首词须命中指令词汇表（data/zpte.json），否则按文本继续扫描
    //（同位/花括号形态下 CSS、JS 等残余花括号保持字面，与引擎行为一致）
    const nameMatch = NAME_PATTERN.exec(text.slice(bodyPos, closeIdx));
    if (!nameMatch || !DIRECTIVE_NAMES.has(nameMatch[0])) {
      pos = bodyPos + 1;
      continue;
    }
    const name = nameMatch[0];
    tags.push({
      start: lIdx,
      end: tagEnd,
      nameStart: bodyPos,
      nameEnd: bodyPos + name.length,
      name,
      isClose: name.charCodeAt(0) === 47 /* '/' */,
    });
    pos = tagEnd;
  }

  return { tags, outputs, comments };
}

/**
 * 块配对：按统一栈做后开先闭配对，产出层级结构
 *
 * 与引擎 validateBlockStack 的思路一致：闭合标签必须与栈顶未闭合块家族一致；
 * 不一致时跳过该闭合标签（大纲/折叠对错排结构保持宽容，不产生垃圾节点）。
 * @param {Array<{start:number,end:number,nameStart:number,nameEnd:number,name:string,isClose:boolean}>} tags scanZpte 产出的逻辑标签
 * @returns {Array<{name:string,open:object,close:object|null,children:Array,markers:Array}>} 顶层已配对块节点（children 为子块，markers 为分支/子块标记）
 */
function pairBlocks(tags) {
  const roots = [];
  const stack = [];
  for (const tag of tags) {
    if (tag.isClose) {
      // 闭合标签：与栈顶同家族才配对
      const family = CLOSE_FAMILY.get(tag.name);
      const top = stack[stack.length - 1];
      if (family && top && top.name === family) {
        top.close = tag;
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent) {
          parent.children.push(top);
        } else {
          roots.push(top);
        }
      }
      continue;
    }
    if (MARKER_DIRECTIVES.has(tag.name)) {
      // 分支/子块标记：挂到当前最内层未闭合块
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.markers.push(tag);
      }
      continue;
    }
    if (BLOCK_DIRECTIVES.has(tag.name)) {
      stack.push({ name: tag.name, open: tag, close: null, children: [], markers: [] });
    }
    // 非块指令（set/template/call 等单 token）不参与结构
  }
  // 未闭合块不入结果（引擎会报 ZTE101，大纲保持干净）
  return roots.filter((node) => node.close);
}

/**
 * 按标签序列收集 literal 保护区（不依赖块配对树——编辑中的未闭合块不应
 * 使保护区失效；引擎中 literal 内容完全不解析，外层 literal 即生效边界）
 * @param {Array<{start:number,end:number,name:string,isClose:boolean}>} tags scanZpte 产出的逻辑标签
 * @param {number} textLength 文档总长度（未闭合 literal 时区间延伸到文档末尾）
 * @returns {Array<{start:number,end:number}>} literal 区间的绝对偏移
 */
function collectLiteralRegions(tags, textLength) {
  const regions = [];
  let openTag = null;
  for (const tag of tags) {
    if (tag.isClose) {
      if (openTag && tag.name === '/literal') {
        regions.push({ start: openTag.start, end: tag.end });
        openTag = null;
      }
      continue;
    }
    // 开启 literal：嵌套写法以外层为准（内层属于字面内容，不参与解析）
    if (tag.name === 'literal' && !openTag) {
      openTag = tag;
    }
  }
  if (openTag) {
    regions.push({ start: openTag.start, end: textLength });
  }
  return regions;
}

/**
 * 判断偏移是否落在任一区间内
 * @param {number} offset 绝对偏移
 * @param {Array<{start:number,end:number}>} regions 区间列表
 * @returns {boolean} 是否落在区间内
 */
function insideRegions(offset, regions) {
  for (const region of regions) {
    if (offset >= region.start && offset < region.end) {
      return true;
    }
  }
  return false;
}

module.exports = {
  DEFAULT_DELIMITERS,
  BLOCK_DIRECTIVES,
  MARKER_DIRECTIVES,
  DIRECTIVE_NAMES,
  getDelimiters,
  scanZpte,
  pairBlocks,
  collectLiteralRegions,
  insideRegions,
};
