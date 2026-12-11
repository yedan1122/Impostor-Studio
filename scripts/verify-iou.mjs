// 轮廓 IoU：网格剪影 vs impostor 剪影。浏览器生命周期统一走 lib/browser。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

const THRESHOLDS = { nearest: 0.8, blend3: 0.8, parallax: 0.92, parallax2: 0.93, orbit36: 0.8 };
fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

let rows;
try {
	rows = await withPage(
		{ port: 5190, cdpPort: 9349, entry: '/verify.html', ready: 'typeof window.__measureIoU === "function"', timeoutMs: 180000 },
		async ({ evaluate, errors }) => {
			const r = await evaluate('window.__measureIoU("/artifacts/ref/subject.glb")', 150000);
			return { r, errors: errors.slice(0, 3) };
		},
	);
} catch (e) {
	console.log('IoU 验收失败：', e.message);
	process.exit(1);
}

const data = rows.r;
let failed = 0;
const lines = ['# 轮廓 IoU 校验\n', '模型 C:/Users/yedan/kvy-ref/CommonTree_1.glb\n'];
lines.push('| 配置 | ' + data[0].views.map((v) => `${v.elevationDeg}°`).join(' | ') + ' | 均值 | 阈值 | 结果 |');
lines.push('|---|' + data[0].views.map(() => '---').join('|') + '|---|---|---|');
for (const r of data) {
	const limit = THRESHOLDS[r.config];
	const ok = r.mean >= limit;
	if (!ok) failed++;
	const cols = r.config === 'orbit36' ? `${r.min.toFixed(3)} 最差 / ${r.mean.toFixed(3)} 均值` : r.views.map((v) => v.iou.toFixed(3)).join(' | ');
	lines.push(`| ${r.config} | ${cols} | ${r.mean.toFixed(3)} | ${limit} | ${ok ? 'PASS' : 'FAIL'} |`);
}
if (rows.errors.length) { failed++; lines.push(`\n页面异常：${rows.errors.join(' | ')}`); }
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('iou-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
