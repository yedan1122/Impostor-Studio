// FBX 路径冒烟：真实 FBX 文件走完整链路，记录指纹供以后对比。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

const fbx = path.join(process.cwd(), 'artifacts', 'fixtures', 'bunny.fbx');
if (!fs.existsSync(fbx)) {
	console.log('缺少 artifacts/fixtures/bunny.fbx。下载：curl -L -o artifacts/fixtures/bunny.fbx https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/fbx/stanford-bunny.fbx');
	process.exit(1);
}

const out = await withPage(
	{ entry: '/index.html', ready: 'typeof window.__impostor === "object"' },
	async ({ evaluate, errors }) => {
		const res = await evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/fixtures/bunny.fbx')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'bunny.fbx'));
			const r = window.__impostor.lastResult();
			return {
				status: document.getElementById('status').textContent,
				radius: r?.spec.radius ?? 0,
				opaque: r?.shares.opaque ?? 0,
				strips: r?.shares.strips ?? 0,
				frames: r?.spec.packed.length ?? 0,
				format: r?.spec.source.format ?? '',
			};
		})()`, 600000);
		return { res, errors };
	},
);

const r = out.res;
const checks = [
	['烘焙完成', /完成/.test(r.status), r.status.slice(0, 60)],
	['解析为 fbx', r.format === 'fbx', r.format],
	['64 帧数据', r.frames === 64, String(r.frames)],
	['半径 > 0', r.radius > 0, r.radius.toFixed(4)],
	['不透明比例合理', r.opaque > 0.05 && r.opaque < 0.95, r.opaque.toFixed(3)],
	['无页面异常', out.errors.length === 0, out.errors.slice(0, 2).join(' | ') || 'none'],
];

let failed = 0;
const lines = ['# FBX 路径冒烟\n', '模型 stanford-bunny.fbx（three.js 示例，ASCII FBX 7.x，8 MB）\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n指纹 radius ${r.radius.toFixed(4)} · opaque ${(r.opaque * 100).toFixed(1)}% · strips ${(r.strips * 100).toFixed(1)}%\n`);
lines.push(`结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('fbx-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
