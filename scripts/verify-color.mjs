// 颜色卡：无光照渲染下，预览像素必须等于源 sRGB 值（只解码一次）。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync('artifacts/fixtures', { recursive: true });
for (const f of ['cube.obj', 'cube.mtl', 'checker.png']) {
	if (!fs.existsSync(path.join('artifacts/fixtures', f))) { console.log('缺少 fixtures，先跑 npm run fixtures'); process.exit(1); }
}

// 棋盘贴图的两档颜色：v=210 与 v=90，g=min(255,v+20)，b=240-v
const EXPECT = [[210, 230, 30], [90, 110, 150]];

const out = await withPage(
	{ port: 5223, cdpPort: 9378, entry: '/index.html', ready: 'typeof window.__impostor === "object"', timeoutMs: 200000 },
	async ({ evaluate, send }) => {
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		await send('Page.reload'); await new Promise(r => setTimeout(r, 1500));
		return evaluate(`(async () => {
			const [obj, mtl, png] = await Promise.all([
				fetch('/artifacts/fixtures/cube.obj').then(r => r.arrayBuffer()),
				fetch('/artifacts/fixtures/cube.mtl').then(r => r.text()),
				fetch('/artifacts/fixtures/checker.png').then(r => r.arrayBuffer()),
			]);
			await window.__impostor.convertFiles([new File([obj], 'cube.obj'), new File([mtl], 'cube.mtl'), new File([png], 'checker.png')]);
			window.__impostor.setLit(false);
			await new Promise(r => setTimeout(r, 600));
			const c = document.querySelector('#preview > canvas');
			const samples = [];
			for (let du = -0.04; du <= 0.041; du += 0.02) for (let dv = -0.04; dv <= 0.041; dv += 0.02) samples.push(window.__impostor.sampleNow(0.5 + du, 0.5 + dv));
			return { samples, canvas: [c.width, c.height] };
		})()`, 180000);
	},
);

const near = (px, want) => px.slice(0, 3).every((v, i) => Math.abs(v - want[i]) <= 14);
const matched = out.samples.filter((s) => s[3] > 250 && EXPECT.some((e) => near(s, e)));
const best = out.samples.map((s) => {
	let min = 999;
	for (const e of EXPECT) min = Math.min(min, Math.max(...e.map((v, i) => Math.abs(s[i] - v))));
	return min;
});
const worstErr = Math.min(...best);

let failed = 0;
const lines = ['# 颜色卡（无光照）\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
const checks = [
	['采样到不透明像素', out.samples.some((s) => s[3] > 250), String(out.samples.filter((s) => s[3] > 250).length) + '/' + out.samples.length],
	['颜色等于源 sRGB（误差 ≤ 14）', matched.length > 0, `最小误差 ${worstErr}`],
];
for (const [name, ok, actual] of checks) { if (!ok) failed++; lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`); }
lines.push(`\n样例：${JSON.stringify(out.samples.slice(0, 3))}`);
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('color-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
