// M2 验收：GLB 回读 + 预算矩阵。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

const out = await withPage({}, async ({ evaluate, errors }) => {
	const budget = await evaluate('window.__budgetMatrix()');
	const exp = await evaluate('window.__exportCheck("/artifacts/ref/subject.glb")');
	// 资产运行配置必须跟着走：这里刻意用与默认不同的值
	const expRt = await evaluate('window.__exportCheck("/artifacts/ref/subject.glb", { runtime: { blend: false, cutout: 0.45, parallaxSteps: 2, mips: false } })');
	return { budget, exp, expRt, errors };
});

const { budget, exp, expRt } = out;
const expect = {
	'4x128': 'allow', '4x256': 'allow', '8x128': 'allow', '8x256': 'allow',
	'8x512': 'warn', '16x256': 'warn', '16x512': 'reject',
};
let failed = 0;
const lines = ['# M2 导出与预算\n', '## 预算矩阵\n', '| grid × cellPx | 图集 | 烘焙目标 | 最终 | 判定 | 期望 | 结果 |', '|---|---|---|---|---|---|---|'];
for (const b of budget) {
	const key = `${b.grid}x${b.cellPx}`;
	const want = expect[key];
	const ok = b.level === want;
	if (!ok) failed++;
	lines.push(`| ${key} | ${b.atlasPx}px | ${(b.bakeBytes / 1048576).toFixed(0)} MB | ${(b.finalBytes / 1048576).toFixed(0)} MB | ${b.level} | ${want} | ${ok ? 'PASS' : 'FAIL'} |`);
}

lines.push('\n## GLB 回读\n');
lines.push('| 检查 | 结果 |');
lines.push('|---|---|');
const checks = [
	['网格数 1', exp.meshCount === 1],
	['顶点数 = rows×4', exp.posCount === exp.expectedRows * 4 && exp.uvCount === exp.posCount],
	['extras.impostor 存在', exp.hasSpec === true],
	['spec 深度相等', exp.specEqual === true],
	['内嵌图集 2 张', exp.images === 2],
	['GLB 有内容', exp.glbBytes > 1000],
	['运行配置随资产导出（parallax 2 / cutout 0.45）', expRt.extrasRuntime?.parallaxSteps === 2 && expRt.extrasRuntime?.cutout === 0.45 && expRt.extrasRuntime?.blend === false, JSON.stringify(expRt.extrasRuntime)],
];
for (const [name, ok] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\nGLB ${exp.glbBytes} bytes，extras 字段 ${JSON.stringify(exp.extrasKeys)}`);
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
if (out.errors.length) lines.push(`页面异常 ${out.errors.slice(0, 2).join(' | ')}`);

writeReport('export-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
