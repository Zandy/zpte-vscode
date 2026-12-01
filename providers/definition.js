'use strict';

/**
 * 定义跳转（E4，DefinitionProvider）
 *
 * 支持的跳转形态（路径语义逐条对齐引擎实现，非任务文案臆造）：
 *   1. `<!--{template child.htm}-->`        → 模板文件（outCache 语义：相对
 *      tplDir 根解析，无 .htm/.html 扩展名自动补 .htm，支持子目录）；
 *   2. `<!--{extends base.htm}-->`          → 父模板文件（同 outCache 语义，
 *      额外支持引号包裹：`<!--{extends 'base.htm'}-->` / `<!--{extends "base.htm"}-->`）；
 *   3. `<!--{include path.php}-->` /
 *      `<!--{include_once path.php}-->`     → 被包含的 PHP 文件（引擎按
 *      `tplDir . 路径` 直拼，不自动补扩展名，支持子目录）；
 *   4. 宏调用跳定义：`<!--{call name="x"}-->` → 同文档 `<!--{macro name="x"}-->`
 *      定义处（引擎宏注册表按模板文件独立、先定义后调用，因此只在当前
 *      文档内匹配；`{call x}` / `<!--{x}-->` 等简写形态引擎不支持，不跳转）。
 *
 * 解析规则：
 *   - 基准目录取 zpte.tplDir 配置；留空时回退文档所在工作区根目录，再回退
 *     文档所在目录（编辑器场景的实用兜底，README 已知限制有说明）；
 *   - 路径含 `$`（引擎运行期动态拼接形态）时无法静态解析，不跳转；
 *   - 目标文件不存在时静默不跳转（不报错）；
 *   - literal 字面块内的指令不参与解析（引擎对字面内容零解析）。
 *
 * 共享底座：providers/scanner.js 的定界符扫描（自定义定界符组合下同样可用）。
 */

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { getDelimiters, scanZpte, collectLiteralRegions, insideRegions } = require('./scanner');

/**
 * 路径跳转指令表：指令名 → { autoExt }（是否沿用 outCache 的自动补 .htm 语义）
 */
const PATH_DIRECTIVES = new Map([
  ['template', { autoExt: true }],
  ['extends', { autoExt: true }],
  ['include', { autoExt: false }],
  ['include_once', { autoExt: false }],
]);

/** macro / call 的 name 属性形态（与 plugins/macros.php 的引号约定一致） */
const ATTR_NAME_PATTERN = /\bname\s*=\s*(["'])([^"']+)\1/;

/** extends 引号包裹形态（引擎文档：支持 'base.htm' 与 "base.htm"） */
const QUOTED_PATTERN = /^(["'])([\s\S]+)\1$/;

/**
 * 从逻辑标签体中提取路径与光标判定跨度（纯函数，冒烟脚本直接复用）
 *
 * 跨度为 [start, end] 双闭区间（绝对偏移，指向文档原文中的路径字符串）。
 * @param {string} text 文档全文
 * @param {{logicLeft:string,logicRight:string,varLeft:string,varRight:string}} delims 定界符组
 * @returns {{
 *   paths: Array<{directive:string,path:string,autoExt:boolean,start:number,end:number}>,
 *   macros: Array<{name:string,valueStart:number,valueEnd:number}>,
 *   calls: Array<{name:string,valueStart:number,valueEnd:number}>
 * }} 路径目标 / 宏定义 / 宏调用
 */
function collectJumpTargets(text, delims) {
  const scan = scanZpte(text, delims);
  const literals = collectLiteralRegions(scan.tags, text.length);
  const paths = [];
  const macros = [];
  const calls = [];

  for (const tag of scan.tags) {
    if (tag.isClose || insideRegions(tag.start, literals)) {
      continue; // 闭合标签与 literal 字面块内不解析
    }
    const pathSpec = PATH_DIRECTIVES.get(tag.name);
    // 标签体：指令名之后、右定界符之前；尾部空白控制修饰符 '-'（右修剪）剥离
    let body = text.slice(tag.nameEnd, tag.end - delims.logicRight.length);
    if (body.endsWith('-')) {
      body = body.slice(0, -1);
    }

    if (pathSpec) {
      const extracted = extractPathToken(tag.name, body, tag.nameEnd);
      if (!extracted) {
        continue; // 空参数或动态路径（含 $，引擎运行期才解析）
      }
      paths.push({
        directive: tag.name,
        path: extracted.value,
        autoExt: pathSpec.autoExt,
        start: extracted.start,
        end: extracted.end,
      });
      continue;
    }

    // macro / call：解析 name 属性值（宏定义收集 + 调用点记录）
    if (tag.name === 'macro' || tag.name === 'call') {
      const attr = ATTR_NAME_PATTERN.exec(body);
      if (!attr) {
        continue;
      }
      // 值跨度：开引号之后的宏名（不含引号）
      const openQuoteAt = body.indexOf(attr[1], attr.index);
      const valueStart = tag.nameEnd + openQuoteAt + 1;
      const valueEnd = valueStart + attr[2].length - 1;
      (tag.name === 'macro' ? macros : calls).push({
        name: attr[2],
        valueStart,
        valueEnd,
      });
    }
  }

  return { paths, macros, calls };
}

/**
 * 按引擎语义从标签体提取路径 token
 *
 * - template：引擎取首个非空白/`}` token（其余部分是 with=… / only）；
 * - extends / include / include_once：引擎取整个剩余体（trim 后）；
 *   extends 额外剥离成对引号（引擎文档明确支持的形态）；
 * - 含 `$` 的动态路径返回 null（无法静态解析）。
 * @param {string} directive 指令名
 * @param {string} body 标签体（已剥尾部修饰符）
 * @param {number} bodyStart 标签体在文档中的起始绝对偏移
 * @returns {{value:string,start:number,end:number}|null} 路径值与 [start,end] 跨度
 */
function extractPathToken(directive, body, bodyStart) {
  let raw;
  let offset;
  if (directive === 'template') {
    // 与引擎一致：首个非空白 token（[^\}\s]+）
    const match = /[^\s}]+/.exec(body);
    if (!match) {
      return null;
    }
    raw = match[0];
    offset = bodyStart + match.index;
  } else {
    const trimmed = body.trim();
    if (!trimmed) {
      return null;
    }
    raw = trimmed;
    offset = bodyStart + (body.length - body.trimStart().length);
    // extends 支持引号包裹：值剥引号，跨度仍覆盖引号内整段（光标在引号上也可跳）
    const quoted = QUOTED_PATTERN.exec(raw);
    if (directive === 'extends' && quoted) {
      raw = quoted[2];
    }
  }
  if (raw.indexOf('$') !== -1) {
    return null; // 动态路径（如 {$dir}/x.htm）：引擎运行期拼接，静态不可解析
  }
  return { value: raw, start: offset, end: offset + raw.length - 1 };
}

/**
 * 解析跳转基准目录：zpte.tplDir → 工作区根目录 → 文档所在目录
 * @param {vscode.TextDocument} document 文档
 * @returns {string} 基准目录绝对路径
 */
function resolveBaseDir(document) {
  const config = vscode.workspace.getConfiguration('zpte');
  const tplDir = String(config.get('tplDir') || '').trim();
  if (tplDir) {
    return tplDir;
  }
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (folder) {
    return folder.uri.fsPath;
  }
  return path.dirname(document.uri.fsPath);
}

/**
 * 把模板路径解析为磁盘文件（对齐引擎：autoExt 时无 .htm/.html 自动补 .htm；
 * path.resolve 消解 ./ ../ 与分隔符差异；目标不存在返回 null——静默不跳转）
 * @param {string} baseDir 基准目录
 * @param {string} rawPath 原始路径
 * @param {boolean} autoExt 是否自动补 .htm（template/extends 的 outCache 语义）
 * @returns {string|null} 目标文件绝对路径
 */
function resolveTemplatePath(baseDir, rawPath, autoExt) {
  let rel = rawPath;
  if (autoExt && !/\.(?:htm|html)$/i.test(rel)) {
    rel += '.htm';
  }
  const abs = path.resolve(baseDir, rel);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (error) {
    return null;
  }
  return stat.isFile() ? abs : null;
}

/**
 * 定义跳转 provider
 */
class ZpteDefinitionProvider {
  /**
   * 光标处定义解析：宏调用/宏定义名 → 定义处；路径字符串 → 模板文件
   * @param {vscode.TextDocument} document 文档
   * @param {vscode.Position} position 光标位置
   * @returns {vscode.Location|undefined} 跳转目标（无可跳目标时 undefined）
   */
  provideDefinition(document, position) {
    const offset = document.offsetAt(position);
    const targets = collectJumpTargets(document.getText(), getDelimiters());

    // 宏调用 → 同文档宏定义（引擎宏注册表按模板文件独立）
    for (const call of targets.calls) {
      if (offset >= call.valueStart && offset <= call.valueEnd) {
        const def = targets.macros.find((item) => item.name === call.name);
        if (def) {
          return this.macroLocation(document, def);
        }
        return undefined; // 无同名宏定义：不跳转
      }
    }
    // 宏定义名自身 → 定义处（标准语义：F12 停留在定义）
    for (const def of targets.macros) {
      if (offset >= def.valueStart && offset <= def.valueEnd) {
        return this.macroLocation(document, def);
      }
    }
    // 路径字符串 → tplDir 下对应模板文件（不存在则静默不跳转）
    for (const target of targets.paths) {
      if (offset >= target.start && offset <= target.end) {
        const abs = resolveTemplatePath(resolveBaseDir(document), target.path, target.autoExt);
        if (!abs) {
          return undefined;
        }
        return new vscode.Location(vscode.Uri.file(abs), new vscode.Position(0, 0));
      }
    }
    return undefined;
  }

  /**
   * 构造指向宏定义 name 属性值的 Location
   * @param {vscode.TextDocument} document 文档
   * @param {{name:string,valueStart:number,valueEnd:number}} def 宏定义
   * @returns {vscode.Location} 定义位置
   */
  macroLocation(document, def) {
    return new vscode.Location(
      document.uri,
      new vscode.Range(document.positionAt(def.valueStart), document.positionAt(def.valueEnd + 1))
    );
  }
}

module.exports = {
  ZpteDefinitionProvider,
  collectJumpTargets,
  extractPathToken,
  resolveBaseDir,
  resolveTemplatePath,
  PATH_DIRECTIVES,
};
