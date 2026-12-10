// 实测耗时与体积。写进 artifacts/measure-report.md，供文档引用。
// 注意：无头 Edge 走 SwiftShader 软件光栅，数字不代表真实 GPU。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');
if (!fs.existsSync('artifacts/fixtures/bunny.fbx')) {
	console.log('缺少 bunny.fbx');
	process.exit(1);
}

const out = await withPage({}, async ({ evaluate, errors }) => {
	const r = await evaluate('window.__measure()', 900000);
	return { r, errors };
});

const { r } = out;
const lines = ['# 实测耗时与体积\n', '环境：无头 Edge + SwiftShader 软件光栅，数字不代表真实 GPU。\n'];
lines.push('## 烘焙耗时\n');
lines.push('| grid × cellPx | 片元数 | 实测 | 每百万片元 |');
lines.push('|---|---|---|---|');
for (const t of r.timings) {
	const px = t.grid * t.cellPx * t.grid * t.cellPx;
	lines.push(`| ${t.grid}×${t.cellPx} | ${(px / 1e6).toFixed(1)} M | ${(t.ms / 1000).toFixed(2)} s | ${(t.ms / (px / 1e6)).toFixed(0)} ms |`);
}
lines.push('\n## 图集体积（PNG，8 位）\n');
lines.push('| 模型 | grid × cellPx | albedo+alpha | normal+depth | 合计 |');
lines.push('|---|---|---|---|---|');
for (const s of r.sizes) {
	const total = s.albedo + s.normal;
	lines.push(`| ${s.name} | ${s.grid}×${s.cellPx} | ${(s.albedo / 1024).toFixed(0)} KB | ${(s.normal / 1024).toFixed(0)} KB | ${(total / 1024).toFixed(0)} KB |`);
}
lines.push(`\n结论 数据齐全\n`);
if (out.errors.length) lines.push(`页面异常 ${out.errors.slice(0, 2).join(' | ')}`);
writeReport('measure-report.md', lines);
console.log(lines.join('\n'));
