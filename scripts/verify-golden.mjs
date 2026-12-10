// 黄金数据回归：无头浏览器跑一遍烘焙，与 kvy-ref 的参考数据比。
// 浏览器生命周期走 scripts/lib/browser.mjs，正常/失败/超时/中断都零残留。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

const REF = 'C:/Users/yedan/kvy-ref';
const argSubject = process.argv.indexOf('--subject');
const subjectSrc = argSubject > -1 ? process.argv[argSubject + 1] : path.join(REF, 'CommonTree_1.glb');

const THRESHOLDS = { radius: 0.01, center: 0.01, packedDelta: 0.15, silhouette: 0.02, opaque: 0.01, strips: 0.01 };
const EXPECT = { opaque: 0.227, strips: 0.338 };

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync(subjectSrc, 'artifacts/ref/subject.glb');

let out;
try {
	out = await withPage(
		{ port: 5189, cdpPort: 9348, entry: '/verify.html', ready: 'typeof window.__runGolden === "function"', timeoutMs: 180000 },
		async ({ evaluate }) => evaluate('window.__runGolden("/artifacts/ref/subject.glb")', 150000),
	);
} catch (e) {
	console.log('黄金数据回归失败：', e.message);
	process.exit(1);
}

const ref = JSON.parse(fs.readFileSync(path.join(REF, 'impostorData.json'), 'utf8'));
const radiusRel = Math.abs(out.radius - ref.radius) / ref.radius;
const centerErr = Math.max(...out.center.map((v, i) => Math.abs(v - ref.center[i])));

let nibbleDiff = 0, nibbleTotal = 0, absDelta = 0, maxDelta = 0, within1 = 0;
for (let k = 0; k < ref.packed.length; k++) {
	for (let row = 0; row < 8; row++) {
		for (const side of [0, 1]) {
			const ours = (out.packed[k]?.[side] ?? 0) >>> (row * 4) & 15;
			const theirs = (ref.packed[k][side] ?? 0) >>> (row * 4) & 15;
			const d = Math.abs(ours - theirs);
			if (d !== 0) nibbleDiff++;
			if (d <= 1) within1++;
			absDelta += d;
			if (d > maxDelta) maxDelta = d;
			nibbleTotal++;
		}
	}
}
const packedDiff = nibbleDiff / nibbleTotal;
const meanDelta = absDelta / nibbleTotal;
const within1Rate = within1 / nibbleTotal;

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const silMeanRef = mean(ref.silhouette);
const silRel = mean(out.silhouette.map((v, i) => Math.abs(v - ref.silhouette[i]))) / silMeanRef;
const opaqueErr = Math.abs(out.shares.opaque - EXPECT.opaque);
const stripsErr = Math.abs(out.shares.strips - EXPECT.strips);

const rows = [
	['radius', `${out.radius.toFixed(4)} vs ${ref.radius.toFixed(4)}`, radiusRel, THRESHOLDS.radius, 'rel'],
	['center 最大偏差', out.center.map((v) => v.toFixed(3)).join(', '), centerErr, THRESHOLDS.center, 'abs'],
	['packed 差异率（参考，不设门槛）', `${nibbleDiff}/${nibbleTotal}`, packedDiff, null, 'rate'],
	['packed 量化误差（1/32 单位）', `均值 ${meanDelta.toFixed(3)}，最大 ${maxDelta}，±1 以内 ${(within1Rate * 100).toFixed(1)}%`, meanDelta, THRESHOLDS.packedDelta, 'abs'],
	['silhouette 相对误差', `${silRel.toFixed(4)}`, silRel, THRESHOLDS.silhouette, 'rel'],
	['不透明面积', `${(out.shares.opaque * 100).toFixed(2)}% vs ${(EXPECT.opaque * 100).toFixed(1)}%`, opaqueErr, THRESHOLDS.opaque, 'pp'],
	['条带面积', `${(out.shares.strips * 100).toFixed(2)}% vs ${(EXPECT.strips * 100).toFixed(1)}%`, stripsErr, THRESHOLDS.strips, 'pp'],
];

let failed = 0;
const lines = ['# 黄金数据回归\n', `模型 ${subjectSrc}\n`, '| 指标 | 实测 | 误差 | 阈值 | 结果 |', '|---|---|---|---|---|'];
for (const [name, actual, err, limit, kind] of rows) {
	const ok = limit === null ? true : err <= limit;
	if (!ok) failed++;
	const fmt = kind === 'pp' ? `${(err * 100).toFixed(2)}pp` : err.toFixed(4);
	const limitText = limit === null ? '—' : kind === 'pp' ? `${(limit * 100).toFixed(0)}pp` : limit;
	lines.push(`| ${name} | ${actual} | ${fmt} | ${limitText} | ${limit === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('golden-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
