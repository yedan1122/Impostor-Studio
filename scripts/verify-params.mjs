// M2 参数面板行为：改参数要重烤，越界组合要被拦。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

const out = await withPage(
	{ entry: '/index.html', ready: 'typeof window.__impostor === "object"' },
	async ({ evaluate, errors }) => {
		await evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/ref/subject.glb')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'tree.glb'));
		})()`);
		const initial = await evaluate('window.__impostor.lastResult().spec.grid + "x" + window.__impostor.lastResult().spec.atlas.cellPx');

		await evaluate(`window.__impostor.setParams({ grid: 4, cellPx: 128 })`);
		const small = await evaluate('window.__impostor.lastResult().spec.grid + "x" + window.__impostor.lastResult().spec.atlas.cellPx + ":" + window.__impostor.lastResult().raw.size');

		await evaluate(`window.__impostor.setParams({ grid: 16, cellPx: 512 })`);
		const status = await evaluate('document.getElementById("status").textContent');
		const stillSmall = await evaluate('window.__impostor.lastResult().spec.grid + "x" + window.__impostor.lastResult().spec.atlas.cellPx');

		await evaluate(`window.__impostor.setParams({ grid: 8, cellPx: 256, parallax: 2, blend: true, cutout: 0.45 })`);
		const back = await evaluate('window.__impostor.lastResult().spec.grid + "x" + window.__impostor.lastResult().spec.atlas.cellPx');
		return { initial, small, status, stillSmall, back, errors };
	},
);

const checks = [
	['默认 8x256', out.initial === '8x256', out.initial],
	['改到 4x128 生效（图集 512px）', out.small === '4x128:512', out.small],
	['16x512 被拦下并给出现存占用', /显存/.test(out.status), out.status.slice(0, 40)],
	['被拦下后不覆盖上一次结果', out.stillSmall === '4x128', out.stillSmall],
	['改回 8x256 生效', out.back === '8x256', out.back],
	['无页面异常', out.errors.length === 0, out.errors.slice(0, 2).join(' | ') || 'none'],
];

let failed = 0;
const lines = ['# M2 参数面板\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('params-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
