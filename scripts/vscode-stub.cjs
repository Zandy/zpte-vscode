'use strict';

/**
 * VSCode API 桩（scripts/smoke-e46.mjs 专用，mock 对象）
 *
 * 仅实现 E4（定义跳转）/ E6（渲染预览）冒烟所需的 API 子集：
 *   - 类型：Position / Range / Location / Uri；
 *   - workspace.getConfiguration：从 __config Map 读取（冒烟脚本注入配置）；
 *   - workspace.getWorkspaceFolder：恒返回 undefined（走文档目录回退）。
 *
 * 注入方式：冒烟脚本通过 Module._resolveFilename 把 require('vscode')
 * 重定向到本文件，不污染仓库依赖（零第三方依赖原则不变）。
 */

/** 位置（行/列，0 基，与 VSCode 语义一致） */
class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

/** 范围（起止 Position） */
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}

/** 跳转目标（uri + range） */
class Location {
  constructor(uri, range) {
    this.uri = uri;
    this.range = range;
  }
}

/** 文档资源标识（冒烟只需 scheme + fsPath） */
class Uri {
  constructor(scheme, fsPath) {
    this.scheme = scheme;
    this.fsPath = fsPath;
  }
  static file(fsPath) {
    return new Uri('file', fsPath);
  }
  toString() {
    return 'file://' + this.fsPath;
  }
  static parse(value) {
    return new Uri('file', String(value).replace(/^file:\/\//, ''));
  }
}

/** 配置值仓库（冒烟脚本经 __config 注入 zpte.* 配置） */
const configValues = new Map();

module.exports = {
  Position,
  Range,
  Location,
  Uri,
  workspace: {
    getConfiguration: (section) => ({
      get: (key, fallback) => {
        const fullKey = (section ? section + '.' : '') + key;
        return configValues.has(fullKey) ? configValues.get(fullKey) : fallback;
      },
    }),
    getWorkspaceFolder: () => undefined,
    openTextDocument: async () => {
      throw new Error('冒烟桩不支持 openTextDocument（E6 冒烟直接调用 renderTemplate）');
    },
  },
  /** 供冒烟脚本写入配置 */
  __config: configValues,
};
