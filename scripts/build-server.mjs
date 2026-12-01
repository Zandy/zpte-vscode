#!/usr/bin/env node
/**
 * server 打包工件构建脚本（0.5.0 新增）
 *
 * LSP-first 架构：语义能力单后端在 zpte-language-server 仓库（独立演进），
 * 业界标准做法是 server 随扩展打包分发——本脚本把 server 仓库的运行时工件
 * 复制进扩展的 server/ 目录（vsce 打包时随 vsix 分发，.vscodeignore 不忽略）：
 *
 *   bin/zpte-lsp   服务入口（php bin/zpte-lsp 拉起）
 *   src/*.php      协议层 / Handlers / 各 Provider / 数据加载 / 引擎桥接
 *   data/zpte.json 语言数据（server 唯一数据源，扩展不再内嵌副本）
 *
 * 导出方式（确定性优先）：
 *   --ref <commit|分支>  经 `git archive <ref>` 从已提交状态导出（默认推荐——
 *                        工件字节与来源提交严格一致，不受源仓库未提交 WIP 影响）；
 *   缺省                 复制源仓库工作树（开发联调用；源工作树对被复制路径
 *                        有未提交改动时会打印警告，BUILD-INFO.txt 记录 dirty）。
 *
 * 复制来源定位（优先级）：命令行参数 → 环境变量 ZPTE_SERVER_DIR →
 * 同级 ../zpte-language-server → ./zpte-language-server。
 * 运行时优先级见 providers/language-client.js：zpte.serverPath 非空时用
 * 外部 server（开发调试），否则用本目录打包工件。
 *
 * 用法：node scripts/build-server.mjs [--ref <commit>] [server仓库路径]
 * 退出码：0 = 复制成功；1 = 源工件不完整；2 = 环境错误
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(HERE, '..');
const DEST_ROOT = path.join(EXT_ROOT, 'server');

/** 需要随包分发的工件目录（运行时集合，不含 server 的 scripts/ 等开发件） */
const COPY_DIRS = ['bin', 'src', 'data'];

/** 源仓库完整性检查的最小文件集 */
const REQUIRED_FILES = ['bin/zpte-lsp', 'src/Server.php', 'src/Handlers.php', 'data/zpte.json'];

/**
 * 环境错误：立即退出（退出码 2）
 * @param {string} message 中文错误说明
 */
function fatal(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

/**
 * 解析命令行：--ref <commit> 可出现在任意位置，其余首个位置参数为源仓库
 * @returns {{ref:string|null,sourceArg:string|null}} 导出引用与源仓库参数
 */
function parseArgs() {
  const argv = process.argv.slice(2);
  let ref = null;
  let sourceArg = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ref') {
      ref = argv[i + 1] || null;
      i += 1;
    } else if (!sourceArg) {
      sourceArg = argv[i];
    }
  }
  return { ref, sourceArg };
}

/**
 * 定位 zpte-language-server 源仓库
 * @param {string|null} sourceArg 命令行指定的源仓库
 * @returns {string} 源仓库绝对路径
 */
function resolveSourceDir(sourceArg) {
  const candidates = [];
  if (sourceArg) {
    candidates.push(sourceArg);
  } else if (process.env.ZPTE_SERVER_DIR) {
    candidates.push(process.env.ZPTE_SERVER_DIR);
  } else {
    candidates.push(path.resolve(EXT_ROOT, '..', 'zpte-language-server'));
    candidates.push(path.resolve(EXT_ROOT, 'zpte-language-server'));
  }
  for (const candidate of candidates) {
    const dir = path.resolve(candidate);
    if (fs.existsSync(path.join(dir, 'bin', 'zpte-lsp'))) {
      return dir;
    }
  }
  fatal(
    `找不到 zpte-language-server 仓库（需要包含 bin/zpte-lsp）。已尝试：${candidates
      .map((item) => path.resolve(item))
      .join('、')}\n  请用参数或环境变量 ZPTE_SERVER_DIR 指定 server 仓库目录。`
  );
}

/**
 * 递归复制目录（目标已清空）
 * @param {string} from 源目录
 * @param {string} to 目标目录
 * @returns {number} 复制的文件数
 */
function copyDir(from, to) {
  let count = 0;
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      count += copyDir(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
      count += 1;
    }
  }
  return count;
}

const { ref, sourceArg } = parseArgs();
const sourceDir = resolveSourceDir(sourceArg);

// 源仓库 HEAD 提交（溯源用；非 git 仓库时 unknown）
let headCommit = 'unknown';
try {
  headCommit = execFileSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch (error) {
  // 非 git 仓库或 git 不可用：记录 unknown 即可
}

// 源工件完整性检查（git archive 模式在导出后仍按落盘结果复核）
for (const rel of REQUIRED_FILES) {
  if (!fs.existsSync(path.join(sourceDir, rel))) {
    fatal(`源仓库缺少工件：${rel}（${sourceDir}）——请先在 server 仓库完成构建/提交。`);
  }
}

// 清空目标后重建（保证 server/ 与来源严格一致，无陈旧残留）
fs.rmSync(DEST_ROOT, { recursive: true, force: true });
fs.mkdirSync(DEST_ROOT, { recursive: true });

let total = 0;
let exportMode = null;
if (ref) {
  // git archive：从已提交状态确定性导出（工件不受源工作树 WIP 影响）
  const archiveDir = path.join(DEST_ROOT, '.archive-tmp');
  fs.mkdirSync(archiveDir, { recursive: true });
  const archive = execFileSync('git', ['-C', sourceDir, 'archive', ref, ...COPY_DIRS], {
    maxBuffer: 64 * 1024 * 1024,
  });
  execFileSync('tar', ['-x', '-C', archiveDir], { input: archive });
  for (const dir of COPY_DIRS) {
    total += copyDir(path.join(archiveDir, dir), path.join(DEST_ROOT, dir));
  }
  fs.rmSync(archiveDir, { recursive: true, force: true });
  exportMode = `git archive ${ref}`;
} else {
  // 工作树复制：开发联调用；对被复制路径有未提交改动时明确警告
  for (const dir of COPY_DIRS) {
    total += copyDir(path.join(sourceDir, dir), path.join(DEST_ROOT, dir));
  }
  let dirty = [];
  try {
    const status = execFileSync('git', ['-C', sourceDir, 'status', '--porcelain', '--', ...COPY_DIRS], {
      encoding: 'utf8',
    });
    dirty = status.split('\n').filter((line) => line.trim().length > 0);
  } catch (error) {
    // 非 git 仓库：无法检测
  }
  if (dirty.length > 0) {
    console.warn(`⚠ 源工作树对被复制路径有 ${dirty.length} 处未提交改动（工件字节 ≠ 来源提交 ${headCommit.slice(0, 7)}）：`);
    for (const line of dirty) {
      console.warn(`    ${line}`);
    }
    console.warn('  正式打包建议使用 --ref <commit> 从已提交状态确定性导出。');
  }
  exportMode = '工作树复制';
}

// 构建信息（溯源：来源仓库、提交、导出方式、复制时间）——check-structure 断言其存在
const copyTime = new Date().toISOString();
fs.writeFileSync(
  path.join(DEST_ROOT, 'BUILD-INFO.txt'),
  [
    '# server 打包工件构建信息（由 scripts/build-server.mjs 生成，勿手改）',
    `来源仓库：${sourceDir}`,
    `来源提交：${headCommit}`,
    `导出方式：${exportMode}`,
    `复制时间：${copyTime}`,
    `工件目录：${COPY_DIRS.join('、')}（共 ${total} 个文件）`,
    `运行时选择：zpte.serverPath 非空用外部 server，否则用本目录（providers/language-client.js）`,
    '',
  ].join('\n')
);

console.log('ZPTE server 打包工件构建');
console.log(`  来源：${sourceDir}（${headCommit}）`);
console.log(`  导出：${exportMode}`);
console.log(`  目标：${DEST_ROOT}`);
console.log(`  工件：${COPY_DIRS.join('、')}（${total} 个文件）+ BUILD-INFO.txt`);
console.log('✓ server/ 已就绪（vsce 打包随 vsix 分发）。');
