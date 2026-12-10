// 贴图解析回归：OBJ + MTL + PNG 三个文件一起给，烤出来的 albedo 必须有方差。
// 没解析到贴图时 albedo 是纯色，sd 会接近 0。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'fixtures'), { recursive: true });
for (const f of ['cube.obj', 'cube.mtl', 'checker.png']) {
	if (!fs.existsSync(path.join('artifacts/fixtures', f))) {
		console.log('缺少测试模型，先跑 npm run fixtures');
		process.exit(1);
	}
}

const out = await withPage({}, async ({ evaluate, errors }) => {
	const r = await evaluate('window.__textureCheck()');
	return { r, errors };
});

const { r } = out;
const checks = [
	['有覆盖（模型烤出来了）', r.opaque > 0.2, (r.opaque * 100).toFixed(1) + '%'],
	['贴图被采样（亮度方差 > 0.05）', r.sdLuma > 0.05, r.sdLuma.toFixed(4)],
	['样本足够', r.samples > 1000, String(r.samples)],
	['无页面异常', out.errors.length === 0, out.errors.slice(0, 2).join(' | ') || 'none'],
];

let failed = 0;
const lines = ['# 贴图解析回归\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n平均亮度 ${r.meanLuma.toFixed(3)}，标准差 ${r.sdLuma.toFixed(4)}\n`);
lines.push(`结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('texture-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
