#!/usr/bin/env node
/**
 * ============================================================================
 * prepack-check.js —— 发布前健康检查
 * ============================================================================
 *
 * 【作用】
 *   在 `npm publish` / `npm pack` 之前自动运行（由 package.json 的
 *   "prepack" 脚本触发），逐项检查插件包是否"可发布"。
 *   任何一项失败都会置 exit code 为 1，阻止发布一个坏包。
 *
 * 【检查项】
 *   1. 必需文件是否存在（lib、类型声明、patch、对齐参数）
 *   2. 至少有待机动画的 thumb
 *   3. 原始 1200×1200 母版不得进 npm 包（体积超限，应放 GitHub Releases）
 *   4. client.js 是官方 bundle 形态（__ModuleLoader__.load + exports.apply）
 *   5. package.json 声明了 dsh.bundle 和 dsh.client（否则装不上）
 *   6. 检查发布清单内的资源和未压缩体积
 *
 * ============================================================================
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 包根目录（scripts/ 的上一级）
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
// 失败/通过 的输出辅助
const fail = (msg) => { console.error(`[prepack-check] FAIL: ${msg}`); process.exitCode = 1; };
const ok = (msg) => console.log(`[prepack-check] ok: ${msg}`);

// ---- 1. 必需文件存在性 ----
const required = [
  'lib/settings-store.js',
  'lib/session-chat.js',
  'lib/capture-screen.ps1',
  'lib/index.js',              // 宿主半侧
  'lib/client.js',             // 浏览器半侧
  'lib/types/index.d.ts',      // 宿主类型声明
  'lib/types/client/index.d.ts', // 客户端类型声明
  'cordis.patch.yml',          // bundle patch（挂载声明）
  // 桌面 Helper（缺任何一个都会让“大肥鱼窗口”起不来，且不会让宿主报错）
  'runtime/electron-helper/main.js',
  'runtime/electron-helper/platform.js',
  'runtime/electron-helper/preload.js',
  'runtime/electron-helper/renderer.js',
  'runtime/electron-helper/index.html',
  // 首次启动自动下载 Electron 依赖的脚本
  'scripts/ensure-electron.mjs',
];
for (const f of required) {
  existsSync(join(ROOT, f)) ? ok(`exists ${f}`) : fail(`missing ${f}`);
}

// ---- 2. 至少有待机动画 thumb（播放必需） ----
const idle = join(ROOT, 'assets', 'thumb', '待机呼吸休闲.webm');
existsSync(idle) ? ok('idle thumb present') : fail('missing 待机呼吸休闲.webm thumb');

// ---- 3. 原始母版不得进 npm 包 ----
// assets/ 根下若有 .webm 就是原始 1200×1200 母版（thumb 在 assets/thumb/ 子目录）
const originals = [];
const assetsRoot = join(ROOT, 'assets');
for (const name of readdirSync(assetsRoot)) {
  if (name.endsWith('.webm')) originals.push(name);
}
if (originals.length > 0) fail(`original masters must not ship in npm package: ${originals.join(', ')} (move them to GitHub Releases)`);
else ok('no original masters in assets/');

// ---- 4. client.js 必须是官方 bundle 形态 ----
const client = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');
client.includes('__ModuleLoader__.load') ? ok('client bundle shape OK') : fail('client.js missing __ModuleLoader__.load');
client.includes('exports.apply') ? ok('client exports apply') : fail('client.js missing exports.apply');

// ---- 5. package.json 必须声明 bundle + client ----
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
if (pkg.dsh?.bundle?.patch) ok('dsh.bundle.patch declared');
else fail('package.json missing dsh.bundle.patch');
if (pkg.dsh?.client?.platform === 'web') ok('dsh.client.web declared');
else fail('package.json missing dsh.client platform web');

// 115 段上游 WebM 约 58.2 MB。按发布清单计算，包含实际随包的节日 GIF。
const sizeOf = (path) => {
  const entry = statSync(path);
  if (!entry.isDirectory()) return entry.size;
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0);
};
const shipped = [...pkg.files, 'package.json', 'LICENSE', 'README.md', 'README.en.md'];
const total = shipped.reduce((sum, name) => sum + sizeOf(join(ROOT, name)), 0);
const mb = (total / 1e6).toFixed(1);
if (total > 64e6) fail(`package too large: ${mb} MB (project budget 64 MB)`);
else ok(`unpacked package size ${mb} MB`);

// ---- 汇总 ----
if (process.exitCode) console.error('\n[prepack-check] fix the failures above before publishing.');
else console.log('\n[prepack-check] all checks passed — ready to pack/publish.');
