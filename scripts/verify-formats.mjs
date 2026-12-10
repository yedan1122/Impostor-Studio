// M3 验收：OBJ 与 GLB 装同一份几何，烤出来的 packed 要一致。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'fixtures'), { recursive: true });
const missing = ['cube.obj', 'cube.mtl'].filter(f => !fs.existsSync(path.join('artifacts/fixtures', f)));
if (missing.length) { console.log('缺少测试模型：', missing.join(', ')); process.exit(1); }

const out = await withPage({}, async ({ evaluate, errors }) => {
	const r = await evaluate('window.__formatCheck("/artifacts/fixtures/cube.obj", "/artifacts/fixtures/cube.mtl")');
	return { r, errors };
});

const { r } = out;
const checks = [
	['radius 相对差 < 1%', r.radiusRel < 0.01, r.radiusRel.toFixed(5)],
	['packed nibble 差异 < 2%', r.diffRate < 0.02, (r.diffRate * 100).toFixed(2) + '%'],
	['GLB 有内容', r.glbBytes > 500, r.glbBytes + ' bytes'],
];

let failed = 0;
const lines = ['# M3 格式等价\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\nOBJ radius ${r.objRadius.toFixed(4)}，GLB radius ${r.glbRadius.toFixed(4)}`);
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
if (out.errors.length) lines.push(`页面异常 ${out.errors.slice(0, 2).join(' | ')}`);
writeReport('formats-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
