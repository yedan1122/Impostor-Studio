import { toRGBA8 } from './postprocess.ts';
import { runBake, type RunResult } from './run.ts';
import { Preview, type PreviewMode } from './preview.ts';
import { exportGLB } from './export.ts';
import { IMPOSTOR_FRAG, IMPOSTOR_VERT } from './runtime.ts';
import { buildZip } from './zip.ts';
import { checkBudget } from './limits.ts';
import type { ImpostorSpec } from './spec.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const drop = $<HTMLDivElement>('drop');
const fileInput = $<HTMLInputElement>('file');
const fileInput2 = $<HTMLInputElement>('file2');
const fileRow = $<HTMLDivElement>('fileRow');
const fileName = $<HTMLSpanElement>('fileName');
const fileMeta = $<HTMLSpanElement>('fileMeta');
const statusEl = $<HTMLDivElement>('status');
const pill = $<HTMLSpanElement>('pill');
const previewHost = $<HTMLDivElement>('preview');
const empty = $<HTMLDivElement>('empty');
const bar = $<HTMLDivElement>('bar');
const barFill = $<HTMLDivElement>('barFill');
const hud = $<HTMLDivElement>('hud');
const hudGrid = $<HTMLSpanElement>('hudGrid');
const hudCell = $<HTMLSpanElement>('hudCell');
const hudRadius = $<HTMLSpanElement>('hudRadius');
const hudOpaque = $<HTMLSpanElement>('hudOpaque');
const hudStrips = $<HTMLSpanElement>('hudStrips');
const framesPanel = $<HTMLDivElement>('frames');
const frameInfo = $<HTMLSpanElement>('frameInfo');
const miniAlbedo = $<HTMLCanvasElement>('miniAlbedo');
const miniNormal = $<HTMLCanvasElement>('miniNormal');
const mapAlbedo = $<HTMLCanvasElement>('mapAlbedo');
const mapNormal = $<HTMLCanvasElement>('mapNormal');
const downloadBtn = $<HTMLButtonElement>('download');
const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode]'));
const toggleBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-toggle]'));
const gridSel = $<HTMLSelectElement>('grid');
const cellSel = $<HTMLSelectElement>('cell');
const rowsSel = $<HTMLSelectElement>('rows');
const blendSel = $<HTMLSelectElement>('blend');
const parSel = $<HTMLSelectElement>('parallax');
const cutSel = $<HTMLInputElement>('cutout');
const cutVal = $<HTMLSpanElement>('cutoutVal');
const presetSel = $<HTMLSelectElement>('preset');
const applyBtn = $<HTMLButtonElement>('apply');
const applyBar = $<HTMLDivElement>('applyBar');
const cancelBtn = $<HTMLButtonElement>('cancel');
const stageBar = document.querySelector('.stage-bar') as HTMLDivElement;
const skeletonText = $<HTMLSpanElement>('skeletonText');
const advToggle = $<HTMLButtonElement>('advToggle');
const runtimeBody = $<HTMLDivElement>('runtimeBody');
const dlg = $<HTMLDialogElement>('atlasDialog');
const atlasBig = $<HTMLCanvasElement>('atlasBig');
const cellView = $<HTMLCanvasElement>('cellView');
const cellInfo = $<HTMLParagraphElement>('cellInfo');
const dlgMeta = $<HTMLSpanElement>('dlgMeta');
const canvases = { albedo: $<HTMLCanvasElement>('albedo'), normal: $<HTMLCanvasElement>('normal') };

const preview = new Preview(previewHost);
let last: RunResult | null = null;
let lastAtlases: { albedo: Uint8Array; normal: Uint8Array } | null = null;
let input: { buffer: ArrayBuffer; format: string; siblings: File[]; name: string } | null = null;

interface BatchItem { name: string; spec: ImpostorSpec; shares: { opaque: number; strips: number }; albedo: Uint8Array; normal: Uint8Array; size: number }
let batch: BatchItem[] = [];
let dirty = false;
let baking = false;
let abortRequested = false;

const MODEL_EXT = ['glb', 'gltf', 'fbx', 'obj'];
const toggles = { wire: false, ghost: false };
let currentMode: PreviewMode = 'parallax';

const PRESETS: Record<string, { grid: number; cell: number; rows: number; blend: boolean; parallax: 0 | 1 | 2 }> = {
	tree: { grid: 8, cell: 256, rows: 8, blend: true, parallax: 1 },
	far: { grid: 4, cell: 128, rows: 8, blend: false, parallax: 0 },
	hero: { grid: 16, cell: 512, rows: 8, blend: true, parallax: 2 },
	hard: { grid: 8, cell: 512, rows: 8, blend: true, parallax: 2 },
};

type UiState = 'idle' | 'busy' | 'done' | 'error';
const PILL_TEXT: Record<UiState, string> = { idle: '空闲', busy: '烘焙中', done: '完成', error: '失败' };

function setStatus(text: string, state: UiState = 'idle') {
	statusEl.textContent = text;
	statusEl.dataset.state = state;
	pill.dataset.state = state;
	pill.textContent = PILL_TEXT[state];
}

function setProgress(done: number, total: number) {
	const pct = total ? Math.round((done / total) * 100) : 0;
	bar.classList.add('on');
	barFill.style.width = `${pct}%`;
	if (pct >= 100) setTimeout(() => bar.classList.remove('on'), 260);
}

function resetProgress() {
	bar.classList.remove('on');
	barFill.style.width = '0%';
}

function params() {
	return {
		grid: Number(gridSel.value),
		cellPx: Number(cellSel.value),
		rows: Number(rowsSel.value),
		blend: blendSel.value === 'blend',
		parallax: Number(parSel.value) as 0 | 1 | 2,
		cutout: Number(cutSel.value),
	};
}

function setDirty(on: boolean) {
	dirty = on;
	applyBar.classList.toggle('on', on && !baking);
	applyBtn.disabled = !on || baking || !input;
}

function setStage(stage: 'idle' | 'parse' | 'bake' | 'ready') {
	previewHost.dataset.stage = stage;
	stageBar.classList.toggle('busy', stage === 'parse' || stage === 'bake');
	cancelBtn.disabled = stage !== 'bake' && stage !== 'parse';
	if (stage === 'parse') skeletonText.textContent = '解析模型…';
}

function syncRange() {
	const v = Number(cutSel.value);
	const pct = ((v - 0.3) / 0.4) * 100;
	cutSel.style.setProperty('--fill', `${pct}%`);
	cutVal.textContent = v.toFixed(2);
}

function drawCanvas(canvas: HTMLCanvasElement, rgba: Uint8Array, size: number) {
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext('2d')!;
	ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), size, size), 0, 0);
}

function applyMode() {
	for (const b of modeBtns) b.classList.toggle('on', b.dataset.mode === currentMode);
	preview.setMode(currentMode);
	const p = params();
	if (currentMode !== 'mesh') preview.setRuntime({ blend: p.blend, parallax: p.parallax, cutout: p.cutout });
}

function applyToggles() {
	for (const b of toggleBtns) b.classList.toggle('on', toggles[b.dataset.toggle as 'wire' | 'ghost']);
	preview.setWire(toggles.wire);
	preview.setGhost(toggles.ghost);
}

function pickModel(files: File[]): { model: File; siblings: File[] } | null {
	const models = files.filter(f => MODEL_EXT.includes(f.name.split('.').pop()!.toLowerCase()));
	if (!models.length) return null;
	const rank = (f: File) => MODEL_EXT.indexOf(f.name.split('.').pop()!.toLowerCase());
	models.sort((a, b) => rank(a) - rank(b) || b.size - a.size);
	return { model: models[0], siblings: files.filter(f => f !== models[0]) };
}

async function bake() {
	if (!input) return;
	const p = params();
	const verdict = checkBudget(p.grid, p.cellPx);
	if (verdict.level === 'reject') {
		setStatus(`这个组合要 ${(verdict.bakeBytes / 1048576).toFixed(0)} MB 显存。${verdict.reason}`, 'error');
		return;
	}
	baking = true;
	abortRequested = false;
	setDirty(false);
	try {
		downloadBtn.disabled = true;
		resetProgress();
		setStage('parse');
		setStatus(`解析 ${input.name}`, 'busy');
		let started = false;
		// 用最近 12 帧的速度推 ETA。开头几帧含着色器编译，用全程平均会给出 46 秒这种假数字
		const stamps: number[] = [];
		const result = await runBake(input.buffer, {
			format: input.format,
			siblings: input.siblings,
			grid: p.grid,
			cellPx: p.cellPx,
			rows: p.rows,
			onProgress: (done, total) => {
				if (!started) { started = true; setStage('bake'); }
				if (abortRequested) throw new DOMException('cancelled', 'AbortError');
				stamps.push(performance.now());
				if (stamps.length > 13) stamps.shift();
				const rate = stamps.length > 1 ? (stamps[stamps.length - 1] - stamps[0]) / (stamps.length - 1) / 1000 : 0;
				const etaText = stamps.length >= 3 && rate > 0 ? `剩余 ${(rate * (total - done)).toFixed(1)}s` : '估算中';
				setProgress(done, total);
				setStatus(`烘焙 ${done}/${total} · ${etaText}`, 'busy');
			},
		});
		setStage('ready');
		setStatus('装配图集与预览…', 'busy');
		last = result;

		const albedo8 = toRGBA8(result.raw.albedo, true);
		const normal8 = toRGBA8(result.raw.normalDepth, false);
		lastAtlases = { albedo: albedo8, normal: normal8 };
		drawCanvas(canvases.albedo, albedo8, result.raw.size);
		drawCanvas(canvases.normal, normal8, result.raw.size);

		preview.load(result.scene, result.spec, albedo8, normal8, result.raw.size);
		preview.setRuntime({ blend: p.blend, parallax: p.parallax, cutout: p.cutout });
		applyMode();
		applyToggles();

		const s = result.spec;
		empty.classList.add('off');
		hud.classList.remove('off');
		framesPanel.classList.remove('off');
		startFrames();
		hudGrid.textContent = String(s.grid);
		hudCell.textContent = String(s.atlas.cellPx);
		hudRadius.textContent = s.radius.toFixed(3);
		hudOpaque.textContent = `${(result.shares.opaque * 100).toFixed(1)}%`;
		hudStrips.textContent = `${(result.shares.strips * 100).toFixed(1)}%`;
		previewHost.classList.add('settled');

		const warn = verdict.level === 'warn' ? ' · 显存偏高' : '';
		setStatus(`完成 · ${s.grid}×${s.grid} 帧 · 每帧 ${s.atlas.cellPx}px · 半径 ${s.radius.toFixed(3)} · 覆盖率 ${(result.shares.opaque * 100).toFixed(1)}%${warn}`, 'done');
		downloadBtn.disabled = false;
	} catch (err) {
		if ((err as Error)?.name === 'AbortError') {
			setStage('idle');
			setStatus('已取消。参数改动还留着，点“应用并重烤”可以重来。', 'idle');
			setDirty(true);
		} else {
			setStage('idle');
			setStatus(`失败：${(err as Error).message}`, 'error');
			console.error(err);
		}
	} finally {
		baking = false;
		setDirty(dirty);
	}
}

async function openFiles(files: File[]) {
	const models = files.filter(f => MODEL_EXT.includes(f.name.split('.').pop()!.toLowerCase()));
	if (!models.length) { setStatus('没有找到模型。支持 GLB、OBJ、FBX，贴图一起拖。', 'error'); return; }
	const rank = (f: File) => MODEL_EXT.indexOf(f.name.split('.').pop()!.toLowerCase());
	models.sort((a, b) => rank(a) - rank(b) || b.size - a.size);
	const siblings = files.filter(f => !models.includes(f));

	if (models.length === 1) {
		input = {
			buffer: await models[0].arrayBuffer(),
			format: models[0].name.split('.').pop()!.toLowerCase(),
			siblings,
			name: models[0].name,
		};
		drop.classList.add('armed');
		fileRow.classList.add('on');
		fileName.textContent = models[0].name;
		const mb = (models[0].size / 1048576).toFixed(1);
		fileMeta.textContent = `${models[0].name} · ${mb} MB${siblings.length ? ` · +${siblings.length} 附件` : ''}`;
		await bake();
		return;
	}
	await runBatch(models, siblings);
}

async function runBatch(models: File[], siblings: File[]) {
	batch = [];
	const p = params();
	const verdict = checkBudget(p.grid, p.cellPx);
	if (verdict.level === 'reject') { setStatus(`这个组合要 ${(verdict.bakeBytes / 1048576).toFixed(0)} MB 显存，批量更容易爆。`, 'error'); return; }

	drop.classList.add('armed');
	fileRow.classList.add('on');
	fileName.textContent = `${models.length} 个模型`;
	fileMeta.textContent = `批量 · ${models.length} 个`;

	for (let i = 0; i < models.length; i++) {
		const model = models[i];
		setStatus(`批量 ${i + 1}/${models.length} · ${model.name}`, 'busy');
		try {
			const result = await runBake(await model.arrayBuffer(), {
				format: model.name.split('.').pop()!.toLowerCase(),
				siblings,
				grid: p.grid,
				cellPx: p.cellPx,
				rows: p.rows,
				onProgress: (done, total) => {
					setProgress(done, total);
					setStatus(`批量 ${i + 1}/${models.length} · ${model.name} · ${Math.round((done / total) * 100)}%`, 'busy');
				},
			});
			const albedo = toRGBA8(result.raw.albedo, true);
			const normal = toRGBA8(result.raw.normalDepth, false);
			batch.push({ name: model.name, spec: result.spec, shares: result.shares, albedo, normal, size: result.raw.size });
			result.raw.albedo = new Float32Array(0);
			result.raw.normalDepth = new Float32Array(0);
			last = result;
			lastAtlases = { albedo, normal };
			drawCanvas(canvases.albedo, albedo, result.raw.size);
			drawCanvas(canvases.normal, normal, result.raw.size);
			preview.load(result.scene, result.spec, albedo, normal, result.raw.size);
			preview.setRuntime({ blend: p.blend, parallax: p.parallax, cutout: p.cutout });
			applyMode();
			applyToggles();
			empty.classList.add('off');
			hud.classList.remove('off');
			hudRadius.textContent = result.spec.radius.toFixed(3);
			hudOpaque.textContent = `${(result.shares.opaque * 100).toFixed(1)}%`;
			hudStrips.textContent = `${(result.shares.strips * 100).toFixed(1)}%`;
		} catch (err) {
			console.error(err);
		}
	}
	setStatus(`批量完成 ${batch.length}/${models.length}。预览是最后一个，打包会把全部合格项装进 zip。`, batch.length ? 'done' : 'error');
	downloadBtn.disabled = batch.length === 0;
}

for (const btn of modeBtns) {
	btn.addEventListener('click', () => { currentMode = btn.dataset.mode as PreviewMode; applyMode(); });
}
for (const btn of toggleBtns) {
	btn.addEventListener('click', () => {
		const key = btn.dataset.toggle as 'wire' | 'ghost';
		toggles[key] = !toggles[key];
		applyToggles();
	});
}
// 昂贵参数：只标脏，等用户显式提交。避免改一下卡 6 秒还没有预期
for (const sel of [gridSel, cellSel, rowsSel]) sel.addEventListener('change', () => setDirty(true));
applyBtn.addEventListener('click', () => void bake());
cancelBtn.addEventListener('click', () => { abortRequested = true; setStatus('正在取消…', 'busy'); });
for (const sel of [blendSel, parSel]) sel.addEventListener('change', () => { currentMode = 'parallax'; applyMode(); });
cutSel.addEventListener('input', () => {
	let frameState: { grid: number; cells: Array<{ i: number; j: number; w: number }>; nearest: { i: number; j: number } } | null = null;

/** 把当前帧画到右下角两张缩略图上：底图是全图集，描边是正在用的格子，透明度即权重。 */
function paintFrames() {
	if (!frameState || !last) return;
	const grid = frameState.grid;
	const size = last.raw.size;
	const cellPx = size / grid;
	const n = frameState.nearest;
	const topRow = grid - 1 - n.j;

	for (const [big, map, src] of [[miniAlbedo, mapAlbedo, canvases.albedo], [miniNormal, mapNormal, canvases.normal]] as const) {
		// 大图：把当前帧（最近的 cell）铺满，256px 原像素，看得清
		const bctx = big.getContext('2d')!;
		bctx.clearRect(0, 0, big.width, big.height);
		bctx.imageSmoothingEnabled = false;
		bctx.drawImage(src, n.i * cellPx, topRow * cellPx, cellPx, cellPx, 0, 0, big.width, big.height);

		// 小图：整张图集，标出正在用的 2 到 3 帧，透明度即权重
		const mctx = map.getContext('2d')!;
		mctx.clearRect(0, 0, map.width, map.height);
		mctx.imageSmoothingEnabled = false;
		mctx.drawImage(src, 0, 0, map.width, map.height);
		for (const c of frameState.cells) {
			if (c.w < 0.02) continue;
			const w = map.width / grid;
			const x = c.i * w;
			const y = (grid - 1 - c.j) * w;
			mctx.strokeStyle = `rgba(240,162,74,${(0.25 + 0.75 * c.w).toFixed(3)})`;
			mctx.lineWidth = c.w > 0.5 ? 2 : 1;
			mctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
			mctx.fillStyle = `rgba(240,162,74,${(0.05 + 0.1 * c.w).toFixed(3)})`;
			mctx.fillRect(x, y, w, w);
		}
	}
	const used = frameState.cells.filter(c => c.w >= 0.02);
	frameInfo.textContent = used.length > 1
		? `(${n.i},${n.j}) · ${used.length} 帧 · ${used.map(c => c.w.toFixed(2)).join('/')}`
		: `(${n.i},${n.j}) · 第 ${n.j * grid + n.i} 帧`;
}

function startFrames() {
	paintFrames();
	preview.onFrames = (f) => { frameState = f; paintFrames(); };
	const f = preview.activeFrames();
	frameState = f;
	paintFrames();
}

for (const [kind, canvas] of [['albedo', miniAlbedo], ['normal', miniNormal], ['albedo', mapAlbedo], ['normal', mapNormal]] as const) {
	canvas.addEventListener('click', () => openAtlas(kind));
}

function openAtlas(kind: 'albedo' | 'normal') {
	if (!last || !lastAtlases) return;
	const size = last.raw.size;
	const grid = last.spec.grid;
	const src = kind === 'albedo' ? lastAtlases.albedo : lastAtlases.normal;

	const tmp = document.createElement('canvas');
	tmp.width = tmp.height = size;
	tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(src), size, size), 0, 0);

	const big = 1024;
	atlasBig.width = atlasBig.height = big;
	const ctx = atlasBig.getContext('2d')!;
	ctx.imageSmoothingEnabled = false;
	ctx.drawImage(tmp, 0, 0, big, big);

	ctx.strokeStyle = 'rgba(240,162,74,.35)';
	ctx.lineWidth = 1;
	for (let k = 1; k < grid; k++) {
		const o = Math.round((k / grid) * big) + .5;
		ctx.beginPath(); ctx.moveTo(o, 0); ctx.lineTo(o, big); ctx.stroke();
		ctx.beginPath(); ctx.moveTo(0, o); ctx.lineTo(big, o); ctx.stroke();
	}

	atlasBig.dataset.kind = kind;
	atlasBig.dataset.size = String(size);
	atlasBig.dataset.grid = String(grid);
	dlgMeta.textContent = `${kind === 'albedo' ? 'albedo + coverage' : 'normal + depth'} · ${size}² · ${grid}×${grid}`;
	cellInfo.textContent = '点左侧任意格子，看单帧的原始像素。';
	dlg.showModal();
}

atlasBig.addEventListener('click', (e) => {
	const rect = atlasBig.getBoundingClientRect();
	const size = Number(atlasBig.dataset.size);
	const grid = Number(atlasBig.dataset.grid);
	const u = (e.clientX - rect.left) / rect.width;
	const v = (e.clientY - rect.top) / rect.height;
	const col = Math.min(grid - 1, Math.max(0, Math.floor(u * grid)));
	const rowTop = Math.min(grid - 1, Math.max(0, Math.floor(v * grid)));
	const j = grid - 1 - rowTop;
	const cell = size / grid;
	const kind = atlasBig.dataset.kind as 'albedo' | 'normal';
	const src = kind === 'albedo' ? lastAtlases!.albedo : lastAtlases!.normal;

	const tmp = document.createElement('canvas');
	tmp.width = tmp.height = size;
	tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(src), size, size), 0, 0);

	cellView.width = cellView.height = cell;
	const cctx = cellView.getContext('2d')!;
	cctx.imageSmoothingEnabled = false;
	cctx.drawImage(tmp, col * cell, rowTop * cell, cell, cell, 0, 0, cell, cell);

	cellInfo.textContent = `cell (${col}, ${j}) · ${cell}×${cell}px · 第 ${j * grid + col} 帧`;
});

$<HTMLButtonElement>('dlgClose').addEventListener('click', () => dlg.close());

syncRange();
setStage('idle');
setDirty(false);
	preview.setRuntime({ cutout: Number(cutSel.value) });
});
presetSel.addEventListener('change', () => {
	const preset = PRESETS[presetSel.value];
	if (!preset) return;
	gridSel.value = String(preset.grid);
	cellSel.value = String(preset.cell);
	rowsSel.value = String(preset.rows);
	blendSel.value = preset.blend ? 'blend' : 'nearest';
	parSel.value = String(preset.parallax);
	setDirty(false);
	void bake();
});

advToggle.addEventListener('click', () => {
	const open = runtimeBody.hidden;
	runtimeBody.hidden = !open;
	advToggle.setAttribute('aria-expanded', String(open));
	advToggle.textContent = open ? '收起高级参数' : '高级参数';
});

for (const el of [fileInput, fileInput2]) {
	el.addEventListener('change', () => {
		const files = Array.from(el.files ?? []);
		if (files.length) void openFiles(files);
	});
}
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('hot'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('hot'); });
drop.addEventListener('drop', e => {
	const files = Array.from((e as DragEvent).dataTransfer?.files ?? []);
	if (files.length) void openFiles(files);
});
downloadBtn.addEventListener('click', () => void download());

async function download() {
	if (batch.length > 1) { await downloadBatch(); return; }
	if (!last || !lastAtlases) return;
	const toPng = (canvas: HTMLCanvasElement): Promise<Uint8Array> =>
		new Promise(resolve => canvas.toBlob(async b => resolve(new Uint8Array(await b!.arrayBuffer())), 'image/png'));

	const albedoPng = await toPng(canvases.albedo);
	const normalPng = await toPng(canvases.normal);
	const glb = await exportGLB(last.spec, lastAtlases.albedo, lastAtlases.normal, last.raw.size);
	const json = new TextEncoder().encode(JSON.stringify(last.spec, null, 2));
	const shader = new TextEncoder().encode(
		`// runtime/impostor.vert.glsl\n${IMPOSTOR_VERT}\n\n// runtime/impostor.frag.glsl\n${IMPOSTOR_FRAG}\n`,
	);
	const readme = new TextEncoder().encode(
		`Impostor Studio\n\n` +
		`grid ${last.spec.grid} / cell ${last.spec.atlas.cellPx}px / rows ${last.spec.rows}\n` +
		`radius ${last.spec.radius.toFixed(3)}  center ${last.spec.center.map(v => v.toFixed(3)).join(', ')}\n` +
		`opaque ${(last.shares.opaque * 100).toFixed(1)}%  strips ${(last.shares.strips * 100).toFixed(1)}%\n\n` +
		`impostor.glb      条带网格 + 图集 + extras.impostor（完整 spec）\n` +
		`impostor.glsl     运行时材质，GLSL3，需要 WebGL2\n` +
		`albedo_alpha.png  RGB 线性 albedo 的 sRGB 编码，A 覆盖率\n` +
		`normal_depth.png  RGB 对象空间法线，A 深度 (Z-R)/2R\n`,
	);
	const zip = buildZip([
		{ name: 'albedo_alpha.png', data: albedoPng },
		{ name: 'normal_depth.png', data: normalPng },
		{ name: 'impostor.glb', data: glb },
		{ name: 'impostor_data.json', data: json },
		{ name: 'impostor.glsl', data: shader },
		{ name: 'README.txt', data: readme },
	]);
	const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = 'impostor.zip';
	a.click();
	URL.revokeObjectURL(url);
}

async function downloadBatch() {
	const items = batch;
	const files: Array<{ name: string; data: Uint8Array }> = [];
	const toPng = (canvas: HTMLCanvasElement): Promise<Uint8Array> =>
		new Promise(resolve => canvas.toBlob(async b => resolve(new Uint8Array(await b!.arrayBuffer())), 'image/png'));
	for (let i = 0; i < items.length; i++) {
		const it = items[i];
		const folder = `impostor-${String(i + 1).padStart(2, '0')}-${it.name.replace(/\.[^.]+$/, '')}`;
		const a = document.createElement('canvas');
		a.width = a.height = it.size;
		a.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(it.albedo.buffer, it.albedo.byteOffset, it.albedo.length), it.size, it.size), 0, 0);
		const n = document.createElement('canvas');
		n.width = n.height = it.size;
		n.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(it.normal.buffer, it.normal.byteOffset, it.normal.length), it.size, it.size), 0, 0);
		files.push({ name: `${folder}/albedo_alpha.png`, data: await toPng(a) });
		files.push({ name: `${folder}/normal_depth.png`, data: await toPng(n) });
		files.push({ name: `${folder}/impostor_data.json`, data: new TextEncoder().encode(JSON.stringify(it.spec, null, 2)) });
	}
	const zip = buildZip(files);
	const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = 'impostor-batch.zip';
	a.click();
	URL.revokeObjectURL(url);
}

let frameState: { grid: number; cells: Array<{ i: number; j: number; w: number }>; nearest: { i: number; j: number } } | null = null;

/** 把当前帧画到右下角两张缩略图上：底图是全图集，描边是正在用的格子，透明度即权重。 */
function paintFrames() {
	if (!frameState || !last) return;
	const grid = frameState.grid;
	const size = last.raw.size;
	const cellPx = size / grid;
	const n = frameState.nearest;
	const topRow = grid - 1 - n.j;

	for (const [big, map, src] of [[miniAlbedo, mapAlbedo, canvases.albedo], [miniNormal, mapNormal, canvases.normal]] as const) {
		// 大图：把当前帧（最近的 cell）铺满，256px 原像素，看得清
		const bctx = big.getContext('2d')!;
		bctx.clearRect(0, 0, big.width, big.height);
		bctx.imageSmoothingEnabled = false;
		bctx.drawImage(src, n.i * cellPx, topRow * cellPx, cellPx, cellPx, 0, 0, big.width, big.height);

		// 小图：整张图集，标出正在用的 2 到 3 帧，透明度即权重
		const mctx = map.getContext('2d')!;
		mctx.clearRect(0, 0, map.width, map.height);
		mctx.imageSmoothingEnabled = false;
		mctx.drawImage(src, 0, 0, map.width, map.height);
		for (const c of frameState.cells) {
			if (c.w < 0.02) continue;
			const w = map.width / grid;
			const x = c.i * w;
			const y = (grid - 1 - c.j) * w;
			mctx.strokeStyle = `rgba(240,162,74,${(0.25 + 0.75 * c.w).toFixed(3)})`;
			mctx.lineWidth = c.w > 0.5 ? 2 : 1;
			mctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
			mctx.fillStyle = `rgba(240,162,74,${(0.05 + 0.1 * c.w).toFixed(3)})`;
			mctx.fillRect(x, y, w, w);
		}
	}
	const used = frameState.cells.filter(c => c.w >= 0.02);
	frameInfo.textContent = used.length > 1
		? `(${n.i},${n.j}) · ${used.length} 帧 · ${used.map(c => c.w.toFixed(2)).join('/')}`
		: `(${n.i},${n.j}) · 第 ${n.j * grid + n.i} 帧`;
}

function startFrames() {
	paintFrames();
	preview.onFrames = (f) => { frameState = f; paintFrames(); };
	const f = preview.activeFrames();
	frameState = f;
	paintFrames();
}

for (const [kind, canvas] of [['albedo', miniAlbedo], ['normal', miniNormal], ['albedo', mapAlbedo], ['normal', mapNormal]] as const) {
	canvas.addEventListener('click', () => openAtlas(kind));
}

function openAtlas(kind: 'albedo' | 'normal') {
	if (!last || !lastAtlases) return;
	const size = last.raw.size;
	const grid = last.spec.grid;
	const src = kind === 'albedo' ? lastAtlases.albedo : lastAtlases.normal;

	const tmp = document.createElement('canvas');
	tmp.width = tmp.height = size;
	tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(src), size, size), 0, 0);

	const big = 1024;
	atlasBig.width = atlasBig.height = big;
	const ctx = atlasBig.getContext('2d')!;
	ctx.imageSmoothingEnabled = false;
	ctx.drawImage(tmp, 0, 0, big, big);

	ctx.strokeStyle = 'rgba(240,162,74,.35)';
	ctx.lineWidth = 1;
	for (let k = 1; k < grid; k++) {
		const o = Math.round((k / grid) * big) + .5;
		ctx.beginPath(); ctx.moveTo(o, 0); ctx.lineTo(o, big); ctx.stroke();
		ctx.beginPath(); ctx.moveTo(0, o); ctx.lineTo(big, o); ctx.stroke();
	}

	atlasBig.dataset.kind = kind;
	atlasBig.dataset.size = String(size);
	atlasBig.dataset.grid = String(grid);
	dlgMeta.textContent = `${kind === 'albedo' ? 'albedo + coverage' : 'normal + depth'} · ${size}² · ${grid}×${grid}`;
	cellInfo.textContent = '点左侧任意格子，看单帧的原始像素。';
	dlg.showModal();
}

atlasBig.addEventListener('click', (e) => {
	const rect = atlasBig.getBoundingClientRect();
	const size = Number(atlasBig.dataset.size);
	const grid = Number(atlasBig.dataset.grid);
	const u = (e.clientX - rect.left) / rect.width;
	const v = (e.clientY - rect.top) / rect.height;
	const col = Math.min(grid - 1, Math.max(0, Math.floor(u * grid)));
	const rowTop = Math.min(grid - 1, Math.max(0, Math.floor(v * grid)));
	const j = grid - 1 - rowTop;
	const cell = size / grid;
	const kind = atlasBig.dataset.kind as 'albedo' | 'normal';
	const src = kind === 'albedo' ? lastAtlases!.albedo : lastAtlases!.normal;

	const tmp = document.createElement('canvas');
	tmp.width = tmp.height = size;
	tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(src), size, size), 0, 0);

	cellView.width = cellView.height = cell;
	const cctx = cellView.getContext('2d')!;
	cctx.imageSmoothingEnabled = false;
	cctx.drawImage(tmp, col * cell, rowTop * cell, cell, cell, 0, 0, cell, cell);

	cellInfo.textContent = `cell (${col}, ${j}) · ${cell}×${cell}px · 第 ${j * grid + col} 帧`;
});

$<HTMLButtonElement>('dlgClose').addEventListener('click', () => dlg.close());

syncRange();
setStage('idle');
setDirty(false);

(window as unknown as Record<string, unknown>).__impostor = {
	convertFile: (f: File) => openFiles([f]),
	convertFiles: (fs: File[]) => openFiles(fs),
	lastResult: () => last,
	setMode: (m: PreviewMode) => { currentMode = m; applyMode(); },
	setToggle: (key: 'wire' | 'ghost', on: boolean) => { toggles[key] = on; applyToggles(); },
	debugScene: () => (preview as unknown as { scene: unknown }).scene,
	lookFrom: (i: number, j: number) => { preview.lookFrom(i, j); },
	// 测试钩子：一次改完参数并显式提交，等价于用户点「应用并重烤」
	setParams: (p: Partial<ReturnType<typeof params>>) => {
		if (p.grid !== undefined) gridSel.value = String(p.grid);
		if (p.cellPx !== undefined) cellSel.value = String(p.cellPx);
		if (p.rows !== undefined) rowsSel.value = String(p.rows);
		if (p.blend !== undefined) blendSel.value = p.blend ? 'blend' : 'nearest';
		if (p.parallax !== undefined) parSel.value = String(p.parallax);
		if (p.cutout !== undefined) { cutSel.value = String(p.cutout); syncRange(); }
		setDirty(false);
		return bake();
	},
	frameInfo: () => frameInfo.textContent,
	mapDrawn: () => {
		const c = mapAlbedo.getContext('2d')!;
		const d = c.getImageData(0, 0, mapAlbedo.width, mapAlbedo.height).data;
		let colored = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 8) colored++;
		return colored;
	},
	minisDrawn: () => {
		const c = miniAlbedo.getContext('2d')!;
		const d = c.getImageData(0, 0, miniAlbedo.width, miniAlbedo.height).data;
		let colored = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 8) colored++;
		return colored;
	},
	runBatch: async (fs: File[]) => {
		await openFiles(fs);
		return batch.map(b => ({ name: b.name, radius: b.spec.radius, opaque: b.shares.opaque }));
	},
	batchSize: () => batch.length,
	previewStats: () => {
		const c = document.querySelector('#preview > canvas') as HTMLCanvasElement;
		if (!c) return { nonBg: 0, total: 0 };
		const tmp = document.createElement('canvas');
		tmp.width = c.width; tmp.height = c.height;
		const ctx = tmp.getContext('2d')!;
		ctx.drawImage(c, 0, 0);
		const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
		let n = 0, hits = 0;
		for (let i = 0; i < d.length; i += 16) {
			n++;
			if (Math.abs(d[i] - 20) + Math.abs(d[i + 1] - 24) + Math.abs(d[i + 2] - 29) > 30) hits++;
		}
		return { nonBg: hits / n, total: n };
	},
	canvasSize: () => {
		const host = document.getElementById('preview')!;
		const c = host.querySelector(':scope > canvas')!;
		const hb = host.getBoundingClientRect();
		const cb = c.getBoundingClientRect();
		return { dpr: devicePixelRatio, host: [Math.round(hb.width), Math.round(hb.height)], css: [Math.round(cb.width), Math.round(cb.height)], buffer: [c.width, c.height] };
	},
};
