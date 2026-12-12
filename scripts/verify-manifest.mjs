// .impostor 清单契约：引擎导入器只认这份文件，字段缺一个就得报错。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync('artifacts/ref', { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

const out = await withPage(
	{ port: 5225, cdpPort: 9380, entry: '/index.html', ready: 'typeof window.__impostor === "object"', timeoutMs: 200000 },
	async ({ evaluate, send }) => {
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		await send('Page.reload'); await new Promise(r => setTimeout(r, 1500));
		return evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/ref/subject.glb')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'tree.glb'));
			await new Promise(r => setTimeout(r, 200));
			return window.__impostor.manifest();
		})()`, 180000);
	},
);

const need = ['schemaVersion', 'algorithmVersion', 'adapterVersion', 'identity', 'direction', 'atlas', 'strips', 'channels', 'capture', 'runtime'];
const missing = need.filter((k) => !(k in out));
const ok = {
	versions: out.schemaVersion === 1 && out.algorithmVersion === 1 && typeof out.adapterVersion === 'string',
	direction: out.direction?.domain === 'hemi-octahedral' && out.direction?.grid === 8 && out.direction?.rowMajorFloor === 'j*grid+i',
	atlas: out.atlas?.cellPx === 256 && out.atlas?.size === 2048,
	strips: out.strips?.rows === 8 && out.strips?.bitsPerRow === 4 && JSON.stringify(out.strips?.emptyRow) === '[15,0]',
	channels: out.channels?.invalidDepth === 1 && out.channels?.albedo === 'srgb',
	runtime: typeof out.runtime?.cutout === 'number' && typeof out.runtime?.blend === 'boolean',
	identity: /^[a-z0-9_-]+-[0-9a-f]{8}$/i.test(out.identity?.assetId ?? '') && (out.identity?.contentHash ?? '').length === 32,
};

let failed = 0;
const lines = ['# .impostor 清单契约\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
const rows = [
	['十个顶层字段齐全', missing.length === 0, missing.join(',') || '齐全'],
	['版本三元组', ok.versions, `${out.schemaVersion}/${out.algorithmVersion}/${out.adapterVersion}`],
	['方向域与索引规则', ok.direction, JSON.stringify(out.direction)],
	['图集布局', ok.atlas, JSON.stringify(out.atlas)],
	['条带编码', ok.strips, JSON.stringify(out.strips)],
	['通道语义含无效深度', ok.channels, JSON.stringify(out.channels)],
	['运行配置随资产', ok.runtime, JSON.stringify(out.runtime)],
	['身份可追溯到内容', ok.identity, JSON.stringify(out.identity)],
];
for (const [name, good, actual] of rows) { if (!good) failed++; lines.push(`| ${name} | ${actual} | ${good ? 'PASS' : 'FAIL'} |`); }
lines.push(`\n结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('manifest-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
