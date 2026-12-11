// M3 批量队列：10 个模型顺序烤完，内存不失控。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

const COUNT = Number(process.argv[process.argv.indexOf('--count') + 1]) || 10;

let out;
try {
out = await withPage(
	// 10 个模型跑一遍要两分钟左右，默认 180 秒太紧
	{ entry: '/index.html', ready: 'typeof window.__impostor === "object"', timeoutMs: 600000, evalTimeoutMs: 580000 },
	async ({ evaluate, errors }) => {
		const res = await evaluate(`(async () => {
			// 用 4x128 跑批量：队列验的是顺序、内存、完成率，不是填充率。
			// 8x256 下立方体每帧铺满整张卡，64 帧要 15 秒，十个就超时。
			const g = document.getElementById('grid'); g.value = '4'; g.dispatchEvent(new Event('change'));
			const c = document.getElementById('cell'); c.value = '128'; c.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 100));
			const mem = () => (performance.memory ? performance.memory.usedJSHeapSize : 0);
			const before = mem();
			const buf = await (await fetch('/artifacts/fixtures/cube.obj')).arrayBuffer();
			const files = [];
			for (let i = 0; i < ${COUNT}; i++) files.push(new File([buf], 'cube-' + i + '.obj'));
			const t0 = performance.now();
			const rows = await window.__impostor.runBatch(files);
			const ms = performance.now() - t0;
			return { rows, ms, before, after: mem(), status: document.getElementById('status').textContent };
		})()`, 900000);
		return { res, errors };
	},
);
} catch (e) {
	console.log('批量队列失败：', e.message);
	console.log('| 检查 | 实测 | 结果 |\n|---|---|---|\n| 跑完 10 个 | ' + e.message + ' | FAIL |');
	process.exit(1);
}

const { res } = out;
const rows = res.rows ?? [];
const radii = new Set(rows.map((r) => r.radius.toFixed(4)));
const heapGrowthMb = (res.after - res.before) / 1048576;

const checks = [
	[`${COUNT} 个全部完成`, rows.length === COUNT, `${rows.length}/${COUNT}`],
	['半径一致（同一几何）', radii.size === 1, [...radii].join(',')],
	['不透明比例合理', rows.every((r) => r.opaque > 0.05 && r.opaque < 0.95), rows[0] ? rows[0].opaque.toFixed(3) : 'n/a'],
	['JS 堆增长 < 800 MB', heapGrowthMb < 800, `${heapGrowthMb.toFixed(0)} MB`],
	['无页面异常', out.errors.length === 0, out.errors.slice(0, 2).join(' | ') || 'none'],
];

let failed = 0;
const lines = ['# M3 批量队列\n', `模型数 ${COUNT}，总耗时 ${(res.ms / 1000).toFixed(1)} s\n`, '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('queue-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
