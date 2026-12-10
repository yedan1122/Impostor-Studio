// 预览面板：画布铺满容器（含 dpr 2 的缩放屏）、开关可用、切换有可见变化。
import fs from 'node:fs';
import path from 'node:path';
import { withPage, writeReport } from './harness.mjs';

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

const shot = async (send, name) => {
	const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
	const buf = Buffer.from(r.data, 'base64');
	fs.writeFileSync(path.join('artifacts', name), buf);
	return buf;
};

const run = await withPage(
	{ entry: '/index.html', ready: 'typeof window.__impostor === "object"' },
	async ({ evaluate, send, errors }) => {
		// dpr 1
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
		await send('Page.reload');
		await new Promise(r => setTimeout(r, 2500));
		const size1 = await evaluate('window.__impostor.canvasSize()');

		// dpr 2（Windows 125% 或 200% 缩放就是这个情况）
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 2, mobile: false });
		await send('Page.reload');
		await new Promise(r => setTimeout(r, 2500));
		const size2 = await evaluate('window.__impostor.canvasSize()');

		const controls = await evaluate(`(() => ({
			modes: document.querySelectorAll('[data-mode]').length,
			toggles: document.querySelectorAll('[data-toggle]').length,
			labels: Array.from(document.querySelectorAll('[data-mode],[data-toggle]')).map(b => b.textContent.trim()),
		}))()`);

		await evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/ref/subject.glb')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'tree.glb'));
			window.__impostor.setMode('parallax');
		})()`, 600000);

		await new Promise(r => setTimeout(r, 900));
		const stats = await evaluate('window.__impostor.previewStats()');
		const base = await shot(send, 'preview-base.png');
		await evaluate(`window.__impostor.setToggle('wire', true)`);
		const wireObjects = await evaluate(`(() => {
			let segs = 0, verts = 0, meshes = 0;
			window.__impostor.debugScene().traverse(o => {
				if (o.type === 'LineSegments') { segs++; verts = o.geometry.attributes.position.count; }
				else if (o.isMesh) meshes++;
			});
			return { segs, verts, meshes };
		})()`);
		await new Promise(r => setTimeout(r, 600));
		const wire = await shot(send, 'preview-wire.png');
		await evaluate(`window.__impostor.setToggle('ghost', true)`);
		await new Promise(r => setTimeout(r, 600));
		const ghost = await shot(send, 'preview-ghost.png');

		// 交互模型：昂贵参数只标脏，应用后再烤，烤的过程中能取消
		const dirty = await evaluate(`(async () => {
			const before = window.__impostor.lastResult().spec.grid;
			const s = document.getElementById('grid'); s.value = '4'; s.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 250));
			return { before, bar: getComputedStyle(document.getElementById('applyBar')).display, applyDisabled: document.getElementById('apply').disabled, grid: window.__impostor.lastResult().spec.grid };
		})()`);

		const cancelled = await evaluate(`(async () => {
			document.getElementById('apply').click();
			let midStage = '', midStatus = '', etaSeen = false;
			for (let i = 0; i < 40; i++) {
				await new Promise(r => setTimeout(r, 150));
				midStage = document.getElementById('preview').dataset.stage;
				midStatus = document.getElementById('status').textContent;
				if (/剩余/.test(midStatus)) { etaSeen = true; break; }
				if (midStage === 'idle') break;
			}
			document.getElementById('cancel').click();
			await new Promise(r => setTimeout(r, 1500));
			return { midStage, midStatus, etaSeen, status: document.getElementById('status').textContent, stage: document.getElementById('preview').dataset.stage };
		})()`);

		const atlas = await evaluate(`(async () => {
			const c = document.getElementById('miniAlbedo');
			const box = c.getBoundingClientRect();
			const host = document.getElementById('frames').getBoundingClientRect();
			const before = window.__impostor.frameInfo();
			window.__impostor.lookFrom(0, 7);
			await new Promise(r => setTimeout(r, 400));
			const after = window.__impostor.frameInfo();
			const drawn = window.__impostor.minisDrawn();
			const mapped = window.__impostor.mapDrawn();
			const panel = document.getElementById('frames').getBoundingClientRect();
			c.click();
			await new Promise(r => setTimeout(r, 200));
			const open = document.getElementById('atlasDialog').open;
			document.getElementById('dlgClose').click();
			return { overflow: Math.round(Math.max(0, box.right - host.right)), open, before, after, drawn, mapped, panel: [Math.round(panel.width), Math.round(panel.height)] };
		})()`);

		return { size1, size2, controls, stats, errors, wireObjects, dirty, cancelled, atlas, diffWire: !base.equals(wire), diffGhost: !wire.equals(ghost) };
	},
);

const fit = (s) => Math.abs(s.css[0] - s.host[0]) <= 4 && Math.abs(s.css[1] - s.host[1]) <= 4;
const scaled = (s) => Math.abs(s.buffer[0] - s.css[0] * s.dpr) <= 4 && Math.abs(s.buffer[1] - s.css[1] * s.dpr) <= 4;

const checks = [
	['dpr 1：画布铺满容器', fit(run.size1), `${run.size1.css.join('×')} vs ${run.size1.host.join('×')}`],
	['dpr 1：缓冲 = CSS × dpr', scaled(run.size1), `${run.size1.buffer.join('×')}`],
	['dpr 2：画布铺满容器', fit(run.size2), `${run.size2.css.join('×')} vs ${run.size2.host.join('×')}`],
	['dpr 2：缓冲 = CSS × dpr', scaled(run.size2), `${run.size2.buffer.join('×')}`],
	['四个模式开关在', run.controls.modes === 4, String(run.controls.modes)],
	['两个检查开关在', run.controls.toggles === 2, String(run.controls.toggles)],
	['预览里有内容（非背景 > 5%）', run.stats.nonBg > 0.05, (run.stats.nonBg * 100).toFixed(1) + '%'],
	['线框是 LineSegments 且有 rows×4×2 个顶点', run.wireObjects.segs === 1 && run.wireObjects.verts === 64, JSON.stringify(run.wireObjects)],
	['线框切换有可见变化', run.diffWire === true, run.diffWire ? '不同' : '相同'],
	['源模型切换有可见变化', run.diffGhost === true, run.diffGhost ? '不同' : '相同'],
	['无控制台错误（含着色器编译）', run.errors.length === 0, run.errors.slice(0, 1).join(' | ') || 'none'],
	['昂贵参数只标脏，不自动重烤', run.dirty.bar === 'flex' && run.dirty.grid === run.dirty.before && run.dirty.applyDisabled === false, JSON.stringify(run.dirty)],
	['应用后进入烘焙，可取消', run.cancelled.midStage === 'bake' && /已取消/.test(run.cancelled.status) && run.cancelled.stage === 'idle', `${run.cancelled.midStage} → ${run.cancelled.status.slice(0, 8)}`],
	['烘焙中显示 ETA', run.cancelled.etaSeen === true, run.cancelled.midStatus.slice(0, 26)],
	['帧面板贴在视口内', run.atlas.overflow === 0, `${run.atlas.overflow}px`],
	['大图画出当前帧', run.atlas.drawn > 5000, String(run.atlas.drawn)],
	['定位图画出整张图集', run.atlas.mapped > 2000, String(run.atlas.mapped)],
	['面板不被裁切（高度 >= 150）', run.atlas.panel[1] >= 150, `${run.atlas.panel[0]}×${run.atlas.panel[1]}`],
	['转动视角时当前帧实时变化', run.atlas.after.startsWith('(') && run.atlas.after !== run.atlas.before, `${run.atlas.before} → ${run.atlas.after}`],
	['点缩略图打开细节视图', run.atlas.open === true, String(run.atlas.open)],
];

let failed = 0;
const lines = ['# 预览面板\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of checks) {
	if (!ok) failed++;
	lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`);
}
lines.push(`\n开关：${run.controls.labels.join(' / ')}`);
lines.push(`\n截图 artifacts/preview-base.png、preview-wire.png、preview-ghost.png\n`);
lines.push(`结论 ${failed === 0 ? 'PASS' : `FAIL（${failed} 项）`}\n`);
writeReport('preview-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
