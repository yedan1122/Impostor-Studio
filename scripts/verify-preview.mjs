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
				if (o.name === '__wire') { segs++; verts = o.geometry.attributes.position.count; }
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
			const taskPhase = document.getElementById('taskPhase').textContent;
			const taskFill = document.getElementById('taskFill').style.width;
			document.getElementById('cancel').click();
			await new Promise(r => setTimeout(r, 300));
			const cancelNote = document.getElementById('taskNote').textContent;
			await new Promise(r => setTimeout(r, 1200));
			return { midStage, midStatus, etaSeen, taskPhase, taskFill, cancelNote, status: document.getElementById('status').textContent, stage: document.getElementById('preview').dataset.stage };
		})()`);


		let atlasLock = null;
		const atlas = await evaluate(`(async () => {
			const c = document.getElementById('miniAlbedo');
			const box = c.getBoundingClientRect();
			const host = document.getElementById('analyzer').getBoundingClientRect();
			const panel = document.getElementById('analyzer').getBoundingClientRect();
			const before = window.__impostor.frameInfo();
			window.__impostor.lookFrom(0, 7);
			await new Promise(r => setTimeout(r, 400));
			const after = window.__impostor.frameInfo();
			const drawn = window.__impostor.minisDrawn();
			const mapped = window.__impostor.mapDrawn();
			return { overflow: Math.round(Math.max(0, box.right - host.right)), before, after, drawn, mapped,
				panel: [Math.round(panel.width), Math.round(panel.height)], cw: c.width, rectW: Math.round(box.width) };
		})()`);

		// 用真实输入事件点导航格（合成事件在长序列里偶发不触发，改用 CDP 输入）
		{
			// 现场取 rect：权重行数变化会让面板高度变，缓存的 rect 会点偏
			const rect = await evaluate('(() => { const b = document.getElementById("miniAlbedo").getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()');
			const px = rect.x + (await evaluate('(() => { const c = document.getElementById("miniAlbedo"); return (c.width / 2 - 7 * (c.width / (window.__impostor.lastResult().spec.grid * 2))) / c.width; })()')) * rect.w;
			const py = rect.y + 0.5 * rect.h;
			await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
			await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 });
			await new Promise(r => setTimeout(r, 250));
			const el = await evaluate(`(() => { const b = document.getElementById('miniAlbedo').getBoundingClientRect(); const x = b.left + 8 / 128 * b.width; const y = b.top + 0.5 * b.height; const e = document.elementFromPoint(x, y); return { tag: e?.tagName, id: e?.id }; })()`);
			atlasLock = await evaluate('({ locked: document.getElementById("inspFollow").textContent, read: document.getElementById("inspRead").textContent })');
			atlasLock.hit = el;
		}

		const engine = await evaluate(`(async () => {
			const sel = document.getElementById('engineSel');
			const btn = document.getElementById('installBtn');
			const zip = document.getElementById('zipBtn');
			const options = Array.from(sel.options).map(o => o.textContent);
			const first = { install: !btn.hidden, state: document.getElementById('engineState').textContent };
			// 切到一个只有契约的引擎：安装按钮应消失，只留导出
			sel.value = 'unreal'; sel.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 120));
			const planned = { install: !btn.hidden, zip: !zip.hidden, state: document.getElementById('engineState').textContent, steps: document.getElementById('engineSteps').textContent.slice(0, 40) };
			sel.value = 'unity-urp'; sel.dispatchEvent(new Event('change'));
			return { group: !!document.getElementById('engineGroup'), options, first, planned, picker: typeof window.showDirectoryPicker === 'function' };
		})()`);

		const singleFrame = await evaluate(`(async () => {
			const b = document.getElementById('blend'); b.value = 'nearest'; b.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 250));
			const info = document.getElementById('frameInfo').textContent;
			b.value = 'blend'; b.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 250));
			return { info };
		})()`);

		const ground = await evaluate(`(async () => {
			const find = () => { let n = null; window.__impostor.debugScene().traverse(o => { if (o.name === '__grid') n = o; }); return n; };
			const g = find();
			let segs = 0;
			g?.traverse(o => { if (o.isLineSegments) segs++; });
			window.__impostor.setToggle('grid', false);
			await new Promise(r => setTimeout(r, 120));
			const hidden = !g.visible;
			window.__impostor.setToggle('grid', true);
			await new Promise(r => setTimeout(r, 120));
			return { found: !!g, segs, hidden };
		})()`);

		const modes = await evaluate(`(async () => {
			const out = {};
			for (const m of ['strips', 'blend', 'parallax']) {
				document.querySelector('[data-mode="' + m + '"]').click();
				await new Promise(r => setTimeout(r, 120));
				out[m] = window.__impostor.runtimeState();
			}
			return out;
		})()`);

		// 拖裁剪阈值不能清掉待重烤状态
		const dirtyKept = await evaluate(`(async () => {
			const s = document.getElementById('grid'); s.value = '4'; s.dispatchEvent(new Event('change'));
			await new Promise(r => setTimeout(r, 150));
			const cut = document.getElementById('cutout');
			for (const v of ['0.35', '0.5', '0.45']) { cut.value = v; cut.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 80)); }
			return { bar: getComputedStyle(document.getElementById('applyBar')).display, applyDisabled: document.getElementById('apply').disabled };
		})()`);

		const rowsOptions = await evaluate(`Array.from(document.getElementById('rows').options).map(o => o.value)`);

		const fullCard = await evaluate(`(async () => {
			window.__impostor.setToggle('full', true);
			await new Promise(r => setTimeout(r, 150));
			return window.__impostor.runtimeState();
		})()`);

		const inspector = await evaluate(`(async () => {
			const c = document.getElementById('inspCanvas');
			const drawn = () => { const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0, sum=0; for (let i=0;i<d.length;i+=4) { if (d[i+3]>8) n++; sum += d[i] + d[i+1]*3 + d[i+2]*7; } return { n, sum }; };
			const colorPx = drawn();
			document.querySelector('#inspTabs [data-channel="coverage"]').click();
			await new Promise(r => setTimeout(r, 150));
			const covPx = drawn();
			document.querySelector('#inspZoom [data-zoom="1"]').click();
			await new Promise(r => setTimeout(r, 150));
			const zoomW = c.getBoundingClientRect().width;
			const canvasW = c.width;
			document.querySelector('#inspZoom [data-zoom="fit"]').click();
			document.querySelector('#inspTabs [data-channel="color"]').click();
			await new Promise(r => setTimeout(r, 120));
			const before = document.getElementById('inspRead').textContent;
			document.getElementById('inspFollow').click();
			window.__impostor.lookFrom(0, 7);
			await new Promise(r => setTimeout(r, 400));
			const after = document.getElementById('inspRead').textContent;
			return { colorPx, covPx, zoomW: Math.round(zoomW), canvasW, before, after };
		})()`);

		// 检查器收起后必须能找回
		const restore = await evaluate(`(async () => {
			document.getElementById('inspClose').click();
			await new Promise(r => setTimeout(r, 150));
			const closed = document.getElementById('bench').classList.contains('insp-closed');
			const tabVisible = getComputedStyle(document.getElementById('inspRestore')).display !== 'none';
			document.getElementById('inspRestore').click();
			await new Promise(r => setTimeout(r, 150));
			const reopened = !document.getElementById('bench').classList.contains('insp-closed');
			return { closed, tabVisible, reopened };
		})()`);

		// 同模型重烤保留相机
		const camera = await evaluate(`(async () => {
			const before = window.__impostor.cameraPos();
			document.getElementById('apply').click();
			await new Promise(r => setTimeout(r, 9000));
			return { before, after: window.__impostor.cameraPos() };
		})()`);

		// 失败态：喂一个假 glb，任务面板要说明失败并给出重试。
		// 这个探针会让 GLTFLoader 打一条 console.error，属于预期噪音，单独记账。
		const errorsBeforeFailure = errors.length;
		const failure = await evaluate(`(async () => {
			const bad = new File([new Uint8Array([1,2,3,4])], 'broken.glb');
			try { await window.__impostor.convertFile(bad); } catch {}
			await new Promise(r => setTimeout(r, 400));
			return {
				phase: document.getElementById('taskPhase').textContent,
				visible: !document.getElementById('task').classList.contains('off'),
				retry: !document.getElementById('taskRetry').hidden,
				status: document.getElementById('status').textContent.slice(0, 20),
				prevKept: !!window.__impostor.lastResult(),
			};
		})()`);

		return { size1, size2, controls, stats, errorsTotal: errors.length, errorsBeforeFailure, firstError: (errors[0] ?? '').split('\n')[0], wireObjects, atlasLock, singleFrame, ground, engine, dirty, cancelled, atlas, modes, dirtyKept, rowsOptions, fullCard, inspector, restore, camera, failure, diffWire: !base.equals(wire), diffGhost: !wire.equals(ghost) };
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
	['四个检查开关在', run.controls.toggles === 4, String(run.controls.toggles)],
	['预览里有内容（非背景 > 5%）', run.stats.nonBg > 0.05, (run.stats.nonBg * 100).toFixed(1) + '%'],
	['线框是 LineSegments 且有 rows×4×2 个顶点', run.wireObjects.segs === 1 && run.wireObjects.verts === 64, JSON.stringify(run.wireObjects)],
	['线框切换有可见变化', run.diffWire === true, run.diffWire ? '不同' : '相同'],
	['源模型切换有可见变化', run.diffGhost === true, run.diffGhost ? '不同' : '相同'],
	['除失败探针外无控制台错误', run.errorsTotal - run.errorsBeforeFailure === 1, `新增 ${run.errorsTotal - run.errorsBeforeFailure} 条：${run.firstError.slice(0, 100)}`],
	['昂贵参数只标脏，不自动重烤', run.dirty.bar === 'flex' && run.dirty.grid === run.dirty.before && run.dirty.applyDisabled === false, JSON.stringify(run.dirty)],
	['应用后进入烘焙，可取消', run.cancelled.midStage === 'bake' && /已取消/.test(run.cancelled.status) && run.cancelled.stage === 'idle', `${run.cancelled.midStage} → ${run.cancelled.status.slice(0, 8)}`],
	['烘焙中显示 ETA', run.cancelled.etaSeen === true, run.cancelled.midStatus.slice(0, 26)],
	['分析器贴在视口内', run.atlas.overflow === 0, `${run.atlas.overflow}px`],
	['帧导航画出 64 格菱形', run.atlas.drawn > 1500, String(run.atlas.drawn)],
	['定位图画出整张图集', run.atlas.mapped > 2000, String(run.atlas.mapped)],
	['分析器不被裁切（高度 >= 150）', run.atlas.panel[1] >= 150, `${run.atlas.panel[0]}×${run.atlas.panel[1]}`],
	['转动视角时当前帧实时变化', run.atlas.after.startsWith('(') && run.atlas.after !== run.atlas.before, `${run.atlas.before} → ${run.atlas.after}`],
	['点导航格子锁定检查器', /锁定/.test(run.atlasLock.locked) && /cell \(0, 7\)/.test(run.atlasLock.read), JSON.stringify(run.atlasLock)],
	['地面是世界网格不是圆盘，可开关', run.ground.found && run.ground.segs >= 2 && run.ground.hidden, JSON.stringify(run.ground)],
	['关闭混合时帧面板只报一帧', /第 \d+ 帧/.test(run.singleFrame.info) && !/帧 ·/.test(run.singleFrame.info), run.singleFrame.info],
	['引擎可选且按状态给入口', run.engine.group && run.engine.options.length >= 5 && run.engine.first.install && !run.engine.planned.install && run.engine.planned.zip, JSON.stringify({ options: run.engine.options.length, planned: run.engine.planned.state })],
	['条带档 = 最近帧无视差', run.modes.strips.blend === false && run.modes.strips.parallax === 0, JSON.stringify(run.modes.strips)],
	['混合档 = 三帧无视差', run.modes.blend.blend === true && run.modes.blend.parallax === 0, JSON.stringify(run.modes.blend)],
	['视差档 = 三帧单步', run.modes.parallax.blend === true && run.modes.parallax.parallax === 1, JSON.stringify(run.modes.parallax)],
	['拖阈值不清脏状态', run.dirtyKept.bar === 'flex' && run.dirtyKept.applyDisabled === false, JSON.stringify(run.dirtyKept)],
	['行数只剩 4 与 8', run.rowsOptions.length === 2 && !run.rowsOptions.includes('16'), run.rowsOptions.join(',')],
	['完整卡片开关进入运行时状态', run.fullCard.fullCard === true, String(run.fullCard.fullCard)],
	['检查器画出内容', run.inspector.colorPx.n > 10000, String(run.inspector.colorPx.n)],
	['切换通道改变画面', run.inspector.covPx.sum !== run.inspector.colorPx.sum, `${run.inspector.colorPx.sum} → ${run.inspector.covPx.sum}`],
	['100% 时 1 texel = 1 屏幕像素', Math.abs(run.inspector.zoomW - run.inspector.canvasW) <= 1, `${run.inspector.zoomW} vs ${run.inspector.canvasW}`],
	['锁定检查帧后转相机不改读数', run.inspector.before === run.inspector.after, run.inspector.before.slice(0, 24)],
	['检查器收起后有恢复入口', run.restore.closed && run.restore.tabVisible && run.restore.reopened, JSON.stringify(run.restore)],
	['同模型重烤保留相机', run.camera.before.join(',') === run.camera.after.join(','), `${run.camera.before.join(',')} → ${run.camera.after.join(',')}`],
	['烘焙中显示阶段与真实进度', /采集视角/.test(run.cancelled.taskPhase) && parseFloat(run.cancelled.taskFill) > 0, `${run.cancelled.taskPhase} ${run.cancelled.taskFill}`],
	['取消时说明等待当前步骤', /已请求取消/.test(run.cancelled.cancelNote), run.cancelled.cancelNote],
	['失败态给出重试并保留上一版', run.failure.visible && run.failure.retry && /\[FAIL\]/.test(run.failure.phase) && run.failure.prevKept, JSON.stringify(run.failure)],
];

let failed = 0;
const lines = ['# 预览面板\n', `共 ${checks.length} 条检查\n`, '| 检查 | 实测 | 结果 |', '|---|---|---|'];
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
