// 茶壶对照阶梯：固定机位，一次只换一个因素。
// 输出 IoU 均值/最差与"源模型没有的孤立片段"数量。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

const src = 'C:/Users/yedan/Desktop/teapot.fbx';
if (!fs.existsSync(src)) { console.log('缺少 teapot.fbx'); process.exit(1); }
fs.mkdirSync('artifacts/fixtures', { recursive: true });
fs.copyFileSync(src, 'artifacts/fixtures/teapot.fbx');

const out = await withPage(
	{ port: 5216, cdpPort: 9371, entry: '/verify.html', ready: 'typeof window.__measureIoU === "function"', timeoutMs: 420000 },
	async ({ evaluate }) => {
		const withMips = await evaluate('window.__measureIoU("/artifacts/fixtures/teapot.fbx")', 280000);
		const noMips = await evaluate('window.__measureIoU("/artifacts/fixtures/teapot.fbx", { mips: false })', 280000);
		return { withMips, noMips };
	},
);

let failed = 0;
const lines = ['# 茶壶对照阶梯\n', '模型 teapot.fbx · 8×8 · 256px · 固定机位', ''];
for (const [label, rows] of [['开 mip', out.withMips], ['关 mip', out.noMips]]) {
	lines.push(`## ${label}\n`, '| 配置 | 均值 IoU | 最差 IoU | 孤立片段 |', '|---|---|---|---|');
	for (const r of rows) {
		if (r.config === 'parallax' && r.mean < 0.85) failed++;
		lines.push(`| ${r.config} | ${r.mean.toFixed(3)} | ${r.min.toFixed(3)} | ${r.fragments ?? 0} |`);
	}
	lines.push('');
}
lines.push(`结论 ${failed === 0 ? 'PASS（单步视差均值 >= 0.85）' : 'FAIL（单步视差均值低于 0.85）'}\n`);
writeReport('teapot-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
