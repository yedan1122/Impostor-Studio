import { toRGBA8 } from './postprocess.ts';
import { runBake, type RunResult } from './run.ts';
import { Preview, type PreviewMode } from './preview.ts';
import { HemisphereOverview } from './hemisphere.ts';
import { exportGLB } from './export.ts';
import { IMPOSTOR_FRAG, IMPOSTOR_VERT } from './runtime.ts';
import { buildZip } from './zip.ts';
import { buildManifest } from './manifest.ts';
import { fetchPackage, installInto, packageHash, pickerSupported, PACKAGE_FILES } from './installer.ts';
import { judgeReceipt, readReceipt } from './receipt.ts';
import { DEFAULT_ENGINE, ENGINES, engineById, statusLabel, type EngineTarget } from './engines.ts';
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
const analyzer = $<HTMLDivElement>('analyzer');
const frameInfo = $<HTMLSpanElement>('frameInfo');
const miniAlbedo = $<HTMLCanvasElement>('miniAlbedo');
const miniNormal = $<HTMLCanvasElement>('miniNormal');
const mapAlbedo = $<HTMLCanvasElement>('mapAlbedo');
const mapNormal = $<HTMLCanvasElement>('mapNormal');
const weightsEl = $<HTMLDivElement>('weights');
const hudScaleBar = $<HTMLSpanElement>('hudScale');
const analyzerHead = $<HTMLDivElement>('analyzerHead');
const anCollapse = $<HTMLButtonElement>('anCollapse');
const anMapsBtn = $<HTMLButtonElement>('anMapsBtn');
const anState = $<HTMLSpanElement>('anState');
const anAlbedoCell = $<HTMLSpanElement>('anAlbedoCell');
const anNormalCell = $<HTMLSpanElement>('anNormalCell');
const mapsBox = $<HTMLDivElement>('maps');
const bench = $<HTMLDivElement>('bench');
const inspector = $<HTMLDivElement>('inspector');
const inspCanvas = $<HTMLCanvasElement>('inspCanvas');
const inspWrap = $<HTMLDivElement>('inspWrap');
const inspMeta = $<HTMLSpanElement>('inspMeta');
const inspRead = $<HTMLDivElement>('inspRead');
const inspTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#inspTabs button'));
const inspScopeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#inspScope button'));
const inspZoomBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#inspZoom button'));
const inspFollow = $<HTMLButtonElement>('inspFollow');
const inspChecker = $<HTMLInputElement>('inspChecker');
const inspMips = $<HTMLInputElement>('inspMips');
const task = $<HTMLDivElement>('task');
const taskPhaseEl = $<HTMLSpanElement>('taskPhase');
const taskNameEl = $<HTMLDivElement>('taskName');
const taskTimeEl = $<HTMLSpanElement>('taskTime');
const taskFill = $<HTMLElement>('taskFill');
const taskNote = $<HTMLSpanElement>('taskNote');
const taskCancel = $<HTMLButtonElement>('taskCancel');
const taskRetry = $<HTMLButtonElement>('taskRetry');
const taskDetails = $<HTMLDetailsElement>('taskDetails');
const taskError = $<HTMLPreElement>('taskError');
const engineState = $<HTMLSpanElement>('engineState');
const engineLog = $<HTMLDivElement>('engineLog');
const installBtn = $<HTMLButtonElement>('installBtn');
const zipBtn = $<HTMLButtonElement>('zipBtn');
const engineSel = $<HTMLSelectElement>('engineSel');
const engineSteps = $<HTMLDivElement>('engineSteps');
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

const canvases = { albedo: $<HTMLCanvasElement>('albedo'), normal: $<HTMLCanvasElement>('normal') };

const preview = new Preview(previewHost);
const hemisphere = new HemisphereOverview($('projection'), (i, j) => preview.lookFrom(i, j));
preview.onProjection = state => hemisphere.update(state);
hemisphere.update(preview.projectionState());
let last: RunResult | null = null;
let lastAtlases: { albedo: Uint8Array; normal: Uint8Array } | null = null;
let input: { buffer: ArrayBuffer; format: string; siblings: File[]; name: string } | null = null;

interface BatchItem { name: string; spec: ImpostorSpec; shares: { opaque: number; strips: number }; albedo: Uint8Array; normal: Uint8Array; size: number }
let batch: BatchItem[] = [];
type Channel = 'color' | 'coverage' | 'normal' | 'depth';
const insp = { channel: 'color' as Channel, scope: 'frame' as 'frame' | 'atlas', zoom: 'fit' as 'fit' | '1' | '2', follow: true, locked: { i: 0, j: 0 }, checker: true };
let dirty = false;
let resultVersion = 0;
let jobSeq = 0;
let lastModelName: string | null = null;
let baking = false;
let abortRequested = false;

const MODEL_EXT = ['glb', 'gltf', 'fbx', 'obj'];
const toggles = { wire: false, ghost: false, full: false, grid: true };

/** 唯一的运行时状态源。按钮、下拉、滑块都写这里，渲染只读这里。 */
interface RuntimeState { view: 'mesh' | 'impostor'; blend: boolean; parallax: 0 | 1 | 2; cutout: number }
const runtime: RuntimeState = { view: 'impostor', blend: true, parallax: 1, cutout: 0.4 };

/** 三个算法档位就是三组运行时取值，不再各走一条路。 */
const MODE_PRESETS: Record<string, { blend: boolean; parallax: 0 | 1 | 2 }> = {
	strips: { blend: false, parallax: 0 },
	blend: { blend: true, parallax: 0 },
	parallax: { blend: true, parallax: 1 },
};

function syncModeButtons() {
	const match = runtime.view === 'mesh' ? 'mesh'
		: !runtime.blend && runtime.parallax === 0 ? 'strips'
		: runtime.blend && runtime.parallax === 0 ? 'blend'
		: runtime.blend && runtime.parallax === 1 ? 'parallax'
		: '';
	for (const b of modeBtns) b.classList.toggle('on', b.dataset.mode === match);
	const hint = document.getElementById('modeHint');
	if (hint) hint.textContent = match ? '' : '自定义';
}

function applyRuntime() {
	preview.setMode(runtime.view === 'mesh' ? 'mesh' : 'parallax');
	preview.setRuntime({ blend: runtime.blend, parallax: runtime.parallax, cutout: runtime.cutout });
	preview.setFullCard(toggles.full);
	preview.setGrid(toggles.grid);
	syncModeButtons();
}

function readRuntimeFromControls() {
	runtime.blend = blendSel.value === 'blend';
	runtime.parallax = Number(parSel.value) as 0 | 1 | 2;
	runtime.cutout = Number(cutSel.value);
}

const PRESETS: Record<string, { grid: number; cell: number; rows: number; blend: boolean; parallax: 0 | 1 | 2 }> = {
	tree: { grid: 8, cell: 256, rows: 8, blend: true, parallax: 1 },
	far: { grid: 4, cell: 128, rows: 8, blend: false, parallax: 0 },
	hero: { grid: 16, cell: 512, rows: 8, blend: true, parallax: 2 },
	hard: { grid: 8, cell: 512, rows: 8, blend: true, parallax: 2 },
};

type UiState = 'idle' | 'busy' | 'done' | 'error';
// 终端标记在前，中文在后：扫读靠方括号，理解靠中文
const PILL_TEXT: Record<UiState, string> = {
	idle: '[READY] 空闲',
	busy: '[BUSY] 处理中',
	done: '[DONE] 完成',
	error: '[FAIL] 失败',
};

const STATUS_TAG: Record<UiState, string> = { idle: 'READY', busy: 'RUN', done: 'DONE', error: 'FAIL' };

function setStatus(text: string, state: UiState = 'idle') {
	statusEl.textContent = `[${STATUS_TAG[state]}] ${text}`;
	statusEl.dataset.state = state;
	pill.dataset.state = state;
	pill.textContent = state === 'busy' && currentPhase
		? `[BUSY] ${PHASE_LABEL[currentPhase] ?? '处理中'}`
		: PILL_TEXT[state];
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

const PHASE_LABEL: Record<string, string> = {
	read: '读取文件', parse: '解析与准备', bake: '采集视角',
	color: '整理颜色', depth: '整理深度', bounds: '生成边界', assemble: '装配预览',
};
let taskTimer: number | null = null;
let taskStart = 0;
let currentPhase = '';

function taskBegin(name: string, phase = 'read') {
	taskStart = performance.now();
	currentPhase = phase;
	task.classList.remove('off');
	// 首次导入居中，重烤置顶并保留上一版画面
	task.classList.toggle('strip', !!last);
	taskNameEl.textContent = name;
	taskPhaseEl.textContent = `[${(PHASE_LABEL[phase] ?? phase).toUpperCase()}]`;
	taskNote.textContent = last ? '当前显示上一版结果' : '正在准备工作区';
	taskRetry.hidden = true;
	taskDetails.hidden = true;
	taskError.textContent = '';
	taskFill.style.width = '0%';
	if (taskTimer !== null) clearInterval(taskTimer);
	taskTimer = window.setInterval(() => {
		taskTimeEl.textContent = `${((performance.now() - taskStart) / 1000).toFixed(1)}s`;
	}, 100);
}

function taskPhase(phase: string) {
	currentPhase = phase;
	taskPhaseEl.textContent = `[${(PHASE_LABEL[phase] ?? phase).toUpperCase()}]`;
}

function taskProgress(ratio: number) {
	taskFill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

function taskEnd() {
	task.classList.add('off');
	if (taskTimer !== null) { clearInterval(taskTimer); taskTimer = null; }
}

function taskFail(message: string) {
	if (taskTimer !== null) { clearInterval(taskTimer); taskTimer = null; }
	task.classList.remove('off');
	task.classList.add('strip');
	taskPhaseEl.textContent = '[FAIL]';
	taskNote.textContent = last ? '当前显示上一版结果' : '没有可用结果';
	taskRetry.hidden = false;
	taskDetails.hidden = false;
	taskError.textContent = message;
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


function applyToggles() {
	for (const b of toggleBtns) b.classList.toggle('on', toggles[b.dataset.toggle as 'wire' | 'ghost' | 'full' | 'grid']);
	preview.setWire(toggles.wire);
	preview.setGhost(toggles.ghost);
	preview.setFullCard(toggles.full);
	preview.setGrid(toggles.grid);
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
	// 契约先校验，再进渲染循环。rows 超过 8 是 spec 层面放不下，不是运行期错误
	if (!Number.isInteger(p.rows) || p.rows < 1 || p.rows > 8) {
		setStatus(`条带行数必须是 1 到 8，收到 ${p.rows}。每行 4 bit，两个 uint32 只放得下 8 行。`, 'error');
		return;
	}
	const verdict = checkBudget(p.grid, p.cellPx);
	if (verdict.level === 'reject') {
		setStatus(`这个组合要 ${(verdict.bakeBytes / 1048576).toFixed(0)} MB 显存。${verdict.reason}`, 'error');
		return;
	}
	const job = ++jobSeq;
	baking = true;
	abortRequested = false;
	setDirty(false);
	try {
		downloadBtn.disabled = true;
		resetProgress();
		setStage('parse');
		taskBegin(input.name, 'parse');
		setStatus(`解析 ${input.name}`, 'busy');
		const bakeStart = performance.now();
		let started = false;
		// 用最近 12 帧的速度推 ETA。开头几帧含着色器编译，用全程平均会给出 46 秒这种假数字
		const stamps: number[] = [];
		const result = await runBake(input.buffer, {
			format: input.format,
			siblings: input.siblings,
			grid: p.grid,
			cellPx: p.cellPx,
			rows: p.rows,
			runtime: { blend: p.blend, cutout: p.cutout, parallaxSteps: p.parallax, mips: inspMips.checked },
			onStage: (stage) => {
				taskPhase(stage);
				if (stage === 'bake') setStage('bake');
				// 非采集阶段无法计数：清空进度条表示不定，不给假 100%
				if (stage !== 'bake') taskFill.style.width = '0%';
			},
			shouldAbort: () => abortRequested,
			onProgress: (done, total) => {
				if (!started) { started = true; setStage('bake'); }
				if (abortRequested) throw new DOMException('cancelled', 'AbortError');
				stamps.push(performance.now());
				if (stamps.length > 13) stamps.shift();
				const rate = stamps.length > 1 ? (stamps[stamps.length - 1] - stamps[0]) / (stamps.length - 1) / 1000 : 0;
				const etaText = stamps.length >= 3 && rate > 0 ? `剩余 ${(rate * (total - done)).toFixed(1)}s` : '估算中';
				setProgress(done, total);
				taskProgress(done / total);
				const elapsed = ((performance.now() - bakeStart) / 1000).toFixed(1);
				setStatus(`烘焙 ${done}/${total} · ${etaText} · 已用 ${elapsed}s`, 'busy');
			},
		});
		if (job !== jobSeq) return; // 过时作业：新作业已经接管
		setStage('ready');
		setStatus('装配图集与预览…', 'busy');
		resultVersion++;
		last = result;

		const albedo8 = toRGBA8(result.raw.albedo, true);
		const normal8 = toRGBA8(result.raw.normalDepth, false);
		lastAtlases = { albedo: albedo8, normal: normal8 };
		drawCanvas(canvases.albedo, albedo8, result.raw.size);
		drawCanvas(canvases.normal, normal8, result.raw.size);

		preview.load(result.scene, result.spec, albedo8, normal8, result.raw.size, { keepCamera: lastModelName === input.name });
		lastModelName = input.name;
		readRuntimeFromControls();
		applyRuntime();
		applyToggles();

		const s = result.spec;
		empty.classList.add('off');
		hud.classList.remove('off');
		analyzer.classList.remove('off');
		startFrames();
		drawInspector();
		hudGrid.textContent = String(s.grid);
		hudCell.textContent = String(s.atlas.cellPx);
		hudRadius.textContent = s.radius.toFixed(3);
		hudOpaque.textContent = `${(result.shares.opaque * 100).toFixed(1)}%`;
		hudStrips.textContent = `${(result.shares.strips * 100).toFixed(1)}%`;
		previewHost.classList.add('settled');

		const warn = verdict.level === 'warn' ? ' · 显存偏高' : '';
		setStatus(`完成 · ${s.grid}×${s.grid} 帧 · 每帧 ${s.atlas.cellPx}px · 半径 ${s.radius.toFixed(3)} · 覆盖率 ${(result.shares.opaque * 100).toFixed(1)}%${warn}`, 'done');
		downloadBtn.disabled = false;
		taskEnd();
	} catch (err) {
		if ((err as Error)?.name === 'AbortError') {
			setStage('idle');
			taskEnd();
			setStatus('已取消。参数改动还留着，点“应用并重烤”可以重来。', 'idle');
			setDirty(true);
		} else {
			setStage('idle');
			taskFail((err as Error).message);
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
		setStage('parse');
		setStatus(`读取 ${models[0].name}`, 'busy');
		const readStart = performance.now();
		input = {
			buffer: await models[0].arrayBuffer(),
			format: models[0].name.split('.').pop()!.toLowerCase(),
			siblings,
			name: models[0].name,
		};
		if (abortRequested) { setStatus('已取消读取。', 'idle'); setStage('idle'); return; }
		setStatus(`解析 ${models[0].name} · 读取 ${((performance.now() - readStart) / 1000).toFixed(1)}s`, 'busy');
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

	const failures: string[] = [];
	for (let i = 0; i < models.length; i++) {
		const model = models[i];
		taskBegin(`${model.name}（${i + 1}/${models.length}）`, 'parse');
		setStatus(`批量 ${i + 1}/${models.length} · ${model.name}`, 'busy');
		try {
			const result = await runBake(await model.arrayBuffer(), {
				format: model.name.split('.').pop()!.toLowerCase(),
				siblings,
				grid: p.grid,
				cellPx: p.cellPx,
				rows: p.rows,
				runtime: { blend: p.blend, cutout: p.cutout, parallaxSteps: p.parallax, mips: inspMips.checked },
				onStage: (stage) => { taskPhase(stage); if (stage !== 'bake') taskFill.style.width = '0%'; },
				shouldAbort: () => abortRequested,
				onProgress: (done, total) => {
					setProgress(done, total);
					taskProgress(done / total);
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
			readRuntimeFromControls();
			applyRuntime();
			applyToggles();
			empty.classList.add('off');
			hud.classList.remove('off');
			hudRadius.textContent = result.spec.radius.toFixed(3);
			hudOpaque.textContent = `${(result.shares.opaque * 100).toFixed(1)}%`;
			hudStrips.textContent = `${(result.shares.strips * 100).toFixed(1)}%`;
		} catch (err) {
			failures.push(`${model.name}：${(err as Error).message}`);
			console.error(err);
		}
	}
	taskEnd();
	if (failures.length) {
		taskFail(`批量 ${batch.length}/${models.length} 成功，${failures.length} 项失败`);
		taskError.textContent = failures.join('\n');
		taskDetails.hidden = false;
	}
	setStatus(`批量完成 ${batch.length}/${models.length}${failures.length ? `，失败 ${failures.length}` : ''}。预览是最后一个。`, failures.length ? 'error' : 'done');
	downloadBtn.disabled = batch.length === 0;
}

for (const btn of modeBtns) {
	btn.addEventListener('click', () => {
		const mode = btn.dataset.mode as PreviewMode;
		if (mode === 'mesh') {
			runtime.view = 'mesh';
		} else {
			runtime.view = 'impostor';
			const preset = MODE_PRESETS[mode];
			if (preset) {
				runtime.blend = preset.blend;
				runtime.parallax = preset.parallax;
				blendSel.value = preset.blend ? 'blend' : 'nearest';
				parSel.value = String(preset.parallax);
			}
		}
		applyRuntime();
	});
}
for (const btn of toggleBtns) {
	btn.addEventListener('click', () => {
		const key = btn.dataset.toggle as 'wire' | 'ghost' | 'full' | 'grid';
		toggles[key] = !toggles[key];
		applyToggles();
	});
}
// 昂贵参数：只标脏，等用户显式提交。避免改一下卡 6 秒还没有预期
for (const sel of [gridSel, cellSel, rowsSel]) sel.addEventListener('change', () => setDirty(true));
applyBtn.addEventListener('click', () => void bake());
const requestCancel = () => {
	if (!baking) return;
	abortRequested = true;
	jobSeq++; // 取消后到达的结果一律丢弃
	taskNote.textContent = '已请求取消，等待当前步骤结束';
	setStatus('正在取消…', 'busy');
};
cancelBtn.addEventListener('click', requestCancel);
taskCancel.addEventListener('click', requestCancel);
taskRetry.addEventListener('click', () => { taskRetry.hidden = true; void bake(); });
// 高级参数改动后，档位跟着变；不再出现「按钮说 A、实际渲染 B」
for (const sel of [blendSel, parSel]) sel.addEventListener('change', () => {
	runtime.view = 'impostor';
	readRuntimeFromControls();
	applyRuntime();
});
cutSel.addEventListener('input', () => {
	syncRange();
	// 即时参数只改 uniform，绝不碰烘焙脏状态
	runtime.cutout = Number(cutSel.value);
	applyRuntime();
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
});

for (const el of [fileInput, fileInput2]) {
	el.addEventListener('change', () => {
		const files = Array.from(el.files ?? []);
		if (files.length) void openFiles(files);
	});
}
/** 左栏和 3D 视口共用同一个导入入口，拖到哪儿都能进。 */
function bindDropTarget(el: HTMLElement) {
	for (const ev of ['dragenter', 'dragover']) el.addEventListener(ev, e => { e.preventDefault(); el.classList.add('hot'); });
	for (const ev of ['dragleave', 'drop']) el.addEventListener(ev, e => { e.preventDefault(); el.classList.remove('hot'); });
	el.addEventListener('drop', e => {
		const files = Array.from((e as DragEvent).dataTransfer?.files ?? []);
		if (files.length) void openFiles(files);
	});
}
bindDropTarget(drop);
bindDropTarget(previewHost);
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
	const manifest = buildManifest(last.spec, input?.name ?? 'asset', lastAtlases.albedo, lastAtlases.normal);
	const manifestJson = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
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
		{ name: `${manifest.identity.assetId}.impostor`, data: manifestJson },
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
/**
 * 八面体帧导航：把 8×8 的视角索引摆成菱形。
 * 这是这套工具唯一值得记住的图形语言——索引空间本身就是菱形（i+j 与 i-j），
 * 不是装饰，换个摆放方式就读不出"第几帧在哪个方向"。
 */
function drawDiamond(canvas: HTMLCanvasElement, src: HTMLCanvasElement, grid: number, active: Array<{ i: number; j: number; w: number }>, hover: { i: number; j: number } | null = null, locked: { i: number; j: number } | null = null) {
	const S = canvas.width;
	const ctx = canvas.getContext('2d')!;
	ctx.clearRect(0, 0, S, S);
	ctx.save();
	ctx.translate(S / 2, S / 2);
	const step = S / (grid * 2);
	const cell = src.width / grid;
	for (let j = 0; j < grid; j++) {
		for (let i = 0; i < grid; i++) {
			const x = (i - j) * step;
			const y = (i + j - (grid - 1)) * step;
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(Math.PI / 4);
			ctx.imageSmoothingEnabled = false;
			ctx.drawImage(src, i * cell, (grid - 1 - j) * cell, cell, cell, -step * 0.78, -step * 0.78, step * 1.56, step * 1.56);
			const isLocked = locked && locked.i === i && locked.j === j;
			if (isLocked) {
				ctx.save();
				ctx.setLineDash([3, 2]);
				ctx.strokeStyle = 'rgba(232,185,137,.95)';
				ctx.lineWidth = 1.5;
				ctx.strokeRect(-step * 0.86, -step * 0.86, step * 1.72, step * 1.72);
				ctx.restore();
			}
			const isHover = hover && hover.i === i && hover.j === j;
			if (isHover) {
				ctx.strokeStyle = viewInk(1);
				ctx.lineWidth = 2;
				ctx.strokeRect(-step * 0.86, -step * 0.86, step * 1.72, step * 1.72);
			}
			const w = active.find(c => c.i === i && c.j === j)?.w ?? 0;
			if (w > 0.02) {
				ctx.strokeStyle = viewInk(0.35 + 0.65 * w);
				ctx.lineWidth = w > 0.5 ? 1.6 : 0.8;
				ctx.strokeRect(-step * 0.78, -step * 0.78, step * 1.56, step * 1.56);
			}
			ctx.restore();
		}
	}
	ctx.restore();
}

let hudScale = Number(localStorage.getItem('impostor.hudScale') ?? '1') || 1;

/** Canvas 描边从主题读，只读一次；主题改了整页刷新即可。 */
let viewInkRgb: [number, number, number] | null = null;
function viewInk(alpha: number): string {
	if (!viewInkRgb) {
		const raw = getComputedStyle(document.documentElement).getPropertyValue('--view-ink').trim() || '#dce1db';
		const hex = raw.replace('#', '');
		viewInkRgb = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
	}
	const [r, g, b] = viewInkRgb;
	return `rgba(${r},${g},${b},${alpha})`;
}

/** 倍率改变时连 canvas 的像素尺寸一起改，不能只把 128 的图用 CSS 拉大。 */
function applyHudScale() {
	const px = Math.round(128 * hudScale);
	for (const c of [miniAlbedo, miniNormal]) {
		c.width = px;
		c.height = px;
		c.style.width = `${px}px`;
		c.style.height = `${px}px`;
	}
	// 定位图跟着放大，但保持小比例
	for (const c of [mapAlbedo, mapNormal]) {
		const m = Math.round(56 * Math.min(hudScale, 1.6));
		c.style.width = `${m}px`;
		c.style.height = `${m}px`;
	}
	// 图集：悬停高亮同一格，点击锁定检查器
for (const canvas of [miniAlbedo, miniNormal]) {
	canvas.addEventListener('pointermove', (e) => {
		if (!last) return;
		const cell = cellFromDiamond(canvas, e);
		if (cell) setHover(cell);
	});
	canvas.addEventListener('pointerleave', () => setHover(null));
	canvas.addEventListener('click', (e) => {
		const cell = cellFromDiamond(canvas, e);
		if (cell) lockTo(cell.i, cell.j);
	});
}
// 半球：悬停时高亮对应的图集格
$<HTMLElement>('projectionGraphic').addEventListener('pointermove', (e) => {
	const node = (e.target as Element).closest?.('circle[data-frame]') as SVGCircleElement | null;
	if (!node) return;
	setHover({ i: Number(node.dataset.i), j: Number(node.dataset.j) });
});
$<HTMLElement>('projectionGraphic').addEventListener('pointerleave', () => setHover(null));
// 权重行：悬停联动三视图，点击锁定
weightsEl.addEventListener('mouseover', (e) => {
	const row = (e.target as Element).closest('.wrow') as HTMLElement | null;
	if (row?.dataset.i) setHover({ i: Number(row.dataset.i), j: Number(row.dataset.j) });
});
weightsEl.addEventListener('mouseleave', () => setHover(null));
weightsEl.addEventListener('click', (e) => {
	const row = (e.target as Element).closest('.wrow') as HTMLElement | null;
	if (row?.dataset.i) lockTo(Number(row.dataset.i), Number(row.dataset.j));
});

for (const b of Array.from(hudScaleBar.querySelectorAll('button'))) {
		b.classList.toggle('on', Math.abs(Number(b.dataset.scale) - hudScale) < 0.01);
	}
	localStorage.setItem('impostor.hudScale', String(hudScale));
	paintFrames();
}

// 图集：悬停高亮同一格，点击锁定检查器
for (const canvas of [miniAlbedo, miniNormal]) {
	canvas.addEventListener('pointermove', (e) => {
		if (!last) return;
		const cell = cellFromDiamond(canvas, e);
		if (cell) setHover(cell);
	});
	canvas.addEventListener('pointerleave', () => setHover(null));
	canvas.addEventListener('click', (e) => {
		const cell = cellFromDiamond(canvas, e);
		if (cell) lockTo(cell.i, cell.j);
	});
}
// 半球：悬停时高亮对应的图集格
$<HTMLElement>('projectionGraphic').addEventListener('pointermove', (e) => {
	const node = (e.target as Element).closest?.('circle[data-frame]') as SVGCircleElement | null;
	if (!node) return;
	setHover({ i: Number(node.dataset.i), j: Number(node.dataset.j) });
});
$<HTMLElement>('projectionGraphic').addEventListener('pointerleave', () => setHover(null));
// 权重行：悬停联动三视图，点击锁定
weightsEl.addEventListener('mouseover', (e) => {
	const row = (e.target as Element).closest('.wrow') as HTMLElement | null;
	if (row?.dataset.i) setHover({ i: Number(row.dataset.i), j: Number(row.dataset.j) });
});
weightsEl.addEventListener('mouseleave', () => setHover(null));
weightsEl.addEventListener('click', (e) => {
	const row = (e.target as Element).closest('.wrow') as HTMLElement | null;
	if (row?.dataset.i) lockTo(Number(row.dataset.i), Number(row.dataset.j));
});

for (const b of Array.from(hudScaleBar.querySelectorAll('button'))) {
	b.addEventListener('click', () => { hudScale = Number(b.dataset.scale); applyHudScale(); });
}
// 拖动整个分析器（标题栏），位置持久化
analyzerHead.addEventListener('pointerdown', (e) => {
	if ((e.target as HTMLElement).closest('button')) return;
	e.preventDefault();
	analyzerHead.setPointerCapture(e.pointerId);
	const rect = analyzer.getBoundingClientRect();
	const host = previewHost.getBoundingClientRect();
	const startX = e.clientX;
	const startY = e.clientY;
	const move = (ev: PointerEvent) => {
		const x = Math.min(host.width - 80, Math.max(0, rect.left - host.left + ev.clientX - startX));
		const y = Math.min(host.height - 40, Math.max(0, rect.top - host.top + ev.clientY - startY));
		analyzer.style.left = `${x}px`;
		analyzer.style.top = `${y}px`;
		analyzer.style.right = 'auto';
		analyzer.style.bottom = 'auto';
	};
	const up = () => {
		analyzerHead.removeEventListener('pointermove', move);
		analyzerHead.removeEventListener('pointerup', up);
		localStorage.setItem('impostor.analyzerPos', JSON.stringify({ left: analyzer.style.left, top: analyzer.style.top }));
	};
	analyzerHead.addEventListener('pointermove', move);
	analyzerHead.addEventListener('pointerup', up);
});
try {
	const saved = JSON.parse(localStorage.getItem('impostor.analyzerPos') ?? 'null');
	if (saved?.left) { analyzer.style.left = saved.left; analyzer.style.top = saved.top; analyzer.style.right = 'auto'; analyzer.style.bottom = 'auto'; }
} catch {}

analyzerHead.addEventListener('dblclick', (e) => {
	if ((e.target as HTMLElement).closest('button, canvas')) return;
	hudScale = 1;
	applyHudScale();
});

anCollapse.addEventListener('click', () => {
	const collapsed = !analyzer.classList.contains('collapsed');
	analyzer.classList.toggle('collapsed', collapsed);
	anCollapse.textContent = collapsed ? '展开' : '收起';
	anCollapse.setAttribute('aria-expanded', String(!collapsed));
});
anMapsBtn.addEventListener('click', () => {
	const on = mapsBox.hidden;
	mapsBox.hidden = !on;
	anMapsBtn.setAttribute('aria-pressed', String(on));
});

let hoverCell: { i: number; j: number } | null = null;

/** 三个视图共用同一个悬停格：这里是唯一的写入点。 */
function setHover(cell: { i: number; j: number } | null) {
	hoverCell = cell;
	paintFrames();
	const key = cell ? `${cell.i},${cell.j}` : '';
	document.querySelectorAll<SVGCircleElement>('#projection .projection-points circle').forEach(n => {
		n.classList.toggle('hover', key !== '' && n.dataset.frame === key);
	});
	for (const row of Array.from(weightsEl.querySelectorAll<HTMLElement>('.wrow'))) {
		row.classList.toggle('hover', row.dataset.frame === key && key !== '');
	}
}

function paintFrames() {
	if (!frameState || !last) return;
	const grid = frameState.grid;
	const size = last.raw.size;
	const cellPx = size / grid;
	const n = frameState.nearest;
	const topRow = grid - 1 - n.j;
	const active = frameState.cells;

	const locked = insp.follow ? null : insp.locked;
	drawDiamond(miniAlbedo, canvases.albedo, grid, active, hoverCell, locked);
	drawDiamond(miniNormal, canvases.normal, grid, active, hoverCell, locked);
	document.querySelectorAll<SVGCircleElement>('#projection .projection-points circle').forEach(n => {
		n.classList.toggle('locked', !!locked && n.dataset.frame === `${locked.i},${locked.j}`);
	});

	// 定位图：整张图集，标出正在用的格子
	for (const [map, src] of [[mapAlbedo, canvases.albedo], [mapNormal, canvases.normal]] as const) {
		const mctx = map.getContext('2d')!;
		mctx.clearRect(0, 0, map.width, map.height);
		mctx.imageSmoothingEnabled = false;
		mctx.drawImage(src, 0, 0, map.width, map.height);
		for (const c of active) {
			if (c.w < 0.02) continue;
			const w = map.width / grid;
			mctx.strokeStyle = viewInk(0.3 + 0.7 * c.w);
			mctx.lineWidth = 1;
			mctx.strokeRect(c.i * w + 0.5, (grid - 1 - c.j) * w + 0.5, w - 1, w - 1);
		}
	}

	// 权重条：A/B/C 三帧的编号与占比
	const used = active.filter(c => c.w >= 0.02).sort((a, b) => b.w - a.w);
	// 永远渲染三行：帧数在 1 到 3 之间变化时面板高度不能跟着跳
	const rows3 = [0, 1, 2].map((k) => {
		const c = used[k];
		if (!c) return `<div class="wrow"><span>${String.fromCharCode(65 + k)}</span><span>—</span><span class="bar"></span><span>—</span></div>`;
		const pct = Math.round(c.w * 100);
		return `<div class="wrow${k === 0 ? ' on' : ''}" data-frame="${c.i},${c.j}" data-i="${c.i}" data-j="${c.j}"><span>${String.fromCharCode(65 + k)}</span><span>(${c.i},${c.j})</span><span class="bar"><i style="width:${pct}%"></i></span><span>${c.w.toFixed(2)}</span></div>`;
	});
	weightsEl.innerHTML = rows3.join('');

	const shown = hoverCell ?? insp.locked ?? n;
	anState.textContent = used.length > 1
		? `(${n.i},${n.j}) · ${used.length} 帧 · ${used.map(c => c.w.toFixed(2)).join('/')}`
		: `(${n.i},${n.j}) · 第 ${n.j * grid + n.i} 帧`;
	anAlbedoCell.textContent = `(${shown.i},${shown.j})`;
	anNormalCell.textContent = `(${shown.i},${shown.j})`;
	frameInfo.textContent = anState.textContent;
}

function startFrames() {
	paintFrames();
	preview.onFrames = (f) => { frameState = f; paintFrames(); if (insp.follow) drawInspector(); };
	const f = preview.activeFrames();
	frameState = f;
	paintFrames();
}

// 点菱形里的格子：把检查器锁到那一帧，而不是弹窗遮住 3D
function lockTo(i: number, j: number) {
	insp.follow = false;
	insp.locked = { i, j };
	syncInspectorButtons();
	setInspectorOpen(true);
	drawInspector();
}
/** 菱形反解：屏幕点回到 (i,j)。三视图与点击共用这一份。 */
function cellFromDiamond(canvas: HTMLCanvasElement, e: PointerEvent | MouseEvent): { i: number; j: number } | null {
	if (!last) return null;
	const grid = last.spec.grid;
	const rect = canvas.getBoundingClientRect();
	const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
	const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
	const S = canvas.width;
	const step = S / (grid * 2);
	const dx = (x - S / 2) / step;
	const dy = (y - S / 2) / step;
	const i = Math.round((dx + dy + grid - 1) / 2);
	const j = Math.round((dy - dx + grid - 1) / 2);
	if (i < 0 || j < 0 || i >= grid || j >= grid) return null;
	return { i, j };
}


// ---------- 纹理检查器 ----------

/** 把图集按通道语义重新组装：颜色/覆盖率取 albedo，法线/深度取 normal 图集。 */
function composeChannel(kind: 'albedo' | 'normal', channel: Channel): HTMLCanvasElement {
	const size = last!.raw.size;
	const src = kind === 'albedo' ? lastAtlases!.albedo : lastAtlases!.normal;
	const out = document.createElement('canvas');
	out.width = out.height = size;
	const ctx = out.getContext('2d')!;
	const img = ctx.createImageData(size, size);
	const d = img.data;
	for (let i = 0; i < size * size; i++) {
		const o = i * 4;
		if (channel === 'color') {
			d[o] = src[o]; d[o + 1] = src[o + 1]; d[o + 2] = src[o + 2]; d[o + 3] = 255;
		} else if (channel === 'coverage') {
			const a = src[o + 3];
			d[o] = d[o + 1] = d[o + 2] = a; d[o + 3] = 255;
		} else if (channel === 'normal') {
			d[o] = src[o]; d[o + 1] = src[o + 1]; d[o + 2] = src[o + 2]; d[o + 3] = 255;
		} else {
			const z = src[o + 3];
			d[o] = d[o + 1] = d[o + 2] = z; d[o + 3] = 255;
		}
	}
	ctx.putImageData(img, 0, 0);
	return out;
}

let composed: { kind: 'albedo' | 'normal'; channel: Channel; version: number; canvas: HTMLCanvasElement } | null = null;

function drawInspector() {
	if (!last || !lastAtlases) { inspRead.textContent = '还没有烘焙结果。'; return; }
	const grid = last.spec.grid;
	const size = last.raw.size;
	const cell = size / grid;
	const kind: 'albedo' | 'normal' = insp.channel === 'color' || insp.channel === 'coverage' ? 'albedo' : 'normal';

	if (!composed || composed.kind !== kind || composed.channel !== insp.channel || composed.version !== resultVersion) {
		composed = { kind, channel: insp.channel, version: resultVersion, canvas: composeChannel(kind, insp.channel) };
	}

	const frame = insp.follow ? (frameState?.nearest ?? { i: 0, j: 0 }) : insp.locked;
	const topRow = grid - 1 - frame.j;

	const sx = insp.scope === 'atlas' ? 0 : frame.i * cell;
	const sy = insp.scope === 'atlas' ? 0 : topRow * cell;
	const sw = insp.scope === 'atlas' ? size : cell;
	const sh = insp.scope === 'atlas' ? size : cell;

	const scale = insp.zoom === 'fit' ? 1 : Number(insp.zoom);
	inspCanvas.width = sw;
	inspCanvas.height = sh;
	const ctx = inspCanvas.getContext('2d')!;
	ctx.imageSmoothingEnabled = false;
	ctx.clearRect(0, 0, sw, sh);
	ctx.drawImage(composed.canvas, sx, sy, sw, sh, 0, 0, sw, sh);

	const wrapW = inspWrap.clientWidth - 20;
	const fit = Math.max(1, Math.floor(wrapW / sw));
	const display = insp.zoom === 'fit' ? Math.min(sw * fit, wrapW) : sw * scale;
	inspCanvas.style.width = `${display}px`;
	inspCanvas.style.height = `${display}px`;

	inspMeta.textContent = insp.scope === 'atlas' ? `${size}² · ${grid}×${grid}` : `${cell}² · cell (${frame.i},${frame.j})`;
	const w = frameState?.cells.find(c => c.i === frame.i && c.j === frame.j)?.w;
	inspRead.innerHTML = insp.scope === 'atlas'
		? `<b>${size}×${size}</b> · ${grid}×${grid} 帧 · 通道 ${insp.channel}`
		: `<b>cell (${frame.i}, ${frame.j})</b> · 第 ${frame.j * grid + frame.i} 帧 · 权重 ${w !== undefined ? w.toFixed(2) : '—'} · ${cell}×${cell}px`;
}

function syncInspectorButtons() {
	for (const b of inspTabs) b.classList.toggle('on', b.dataset.channel === insp.channel);
	for (const b of inspScopeBtns) b.classList.toggle('on', b.dataset.scope === insp.scope);
	for (const b of inspZoomBtns) b.classList.toggle('on', b.dataset.zoom === insp.zoom);
	inspFollow.classList.toggle('on', insp.follow);
	inspFollow.textContent = insp.follow ? '跟随视角' : `锁定 (${insp.locked.i},${insp.locked.j})`;
	inspWrap.classList.toggle('plain', !insp.checker);
}

for (const b of inspTabs) b.addEventListener('click', () => { insp.channel = b.dataset.channel as Channel; syncInspectorButtons(); drawInspector(); });
for (const b of inspScopeBtns) b.addEventListener('click', () => { insp.scope = b.dataset.scope as 'frame' | 'atlas'; syncInspectorButtons(); drawInspector(); });
for (const b of inspZoomBtns) b.addEventListener('click', () => { insp.zoom = b.dataset.zoom as 'fit' | '1' | '2'; syncInspectorButtons(); drawInspector(); });
inspFollow.addEventListener('click', () => {
	if (insp.follow && frameState) insp.locked = { ...frameState.nearest };
	insp.follow = !insp.follow;
	syncInspectorButtons();
	drawInspector();
});
inspChecker.addEventListener('change', () => { insp.checker = inspChecker.checked; syncInspectorButtons(); });
inspMips.addEventListener('change', () => preview.setMips(inspMips.checked));
inspCanvas.addEventListener('mousemove', (e) => {
	if (!last) return;
	const rect = inspCanvas.getBoundingClientRect();
	const px = Math.floor(((e.clientX - rect.left) / rect.width) * inspCanvas.width);
	const py = Math.floor(((e.clientY - rect.top) / rect.height) * inspCanvas.height);
	// 读原始图集，不用合成后的画布：法线/深度视图里 Alpha 是合成的 255，不是源数据
	const grid = last.spec.grid;
	const cell = last.raw.size / grid;
	const kind = insp.channel === 'color' || insp.channel === 'coverage' ? 'albedo' : 'normal';
	const src = kind === 'albedo' ? lastAtlases!.albedo : lastAtlases!.normal;
	const frame = insp.follow ? (frameState?.nearest ?? { i: 0, j: 0 }) : insp.locked;
	const ax = (insp.scope === 'atlas' ? 0 : frame.i * cell) + px;
	const ay = (insp.scope === 'atlas' ? 0 : (grid - 1 - frame.j) * cell) + py;
	const o = (ay * last.raw.size + ax) * 4;
	inspRead.innerHTML = `<b>px (${px}, ${py})</b> · 源 RGBA ${src[o]},${src[o + 1]},${src[o + 2]},${src[o + 3]}`;
});

function setInspectorOpen(on: boolean) {
	bench.classList.toggle('insp-closed', !on);
	$<HTMLButtonElement>('inspToggle').setAttribute('aria-expanded', String(on));
	$<HTMLButtonElement>('inspRestore').setAttribute('aria-expanded', String(on));
	$<HTMLButtonElement>('inspRestore').textContent = on ? '' : '纹理 ◀';
	if (on) drawInspector();
}
$<HTMLButtonElement>('inspClose').addEventListener('click', () => setInspectorOpen(false));
$<HTMLButtonElement>('inspToggle').addEventListener('click', () => setInspectorOpen(bench.classList.contains('insp-closed')));
$<HTMLButtonElement>('inspRestore').addEventListener('click', () => setInspectorOpen(true));
document.addEventListener('keydown', (e) => {
	const el = document.activeElement;
	const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
	if (!typing && (e.key === 'i' || e.key === 'I')) setInspectorOpen(bench.classList.contains('insp-closed'));
});

// 拖动分栏
function bindGrip(el: HTMLElement, cssVar: string, min: number, max: number, invert = false) {
	el.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		el.classList.add('drag');
		el.setPointerCapture(e.pointerId);
		const startX = e.clientX;
		const start = parseFloat(getComputedStyle(bench).getPropertyValue(cssVar)) || (invert ? 380 : 260);
		const move = (ev: PointerEvent) => {
			const delta = (ev.clientX - startX) * (invert ? -1 : 1);
			const next = Math.min(max, Math.max(min, start + delta));
			bench.style.setProperty(cssVar, `${next}px`);
			drawInspector();
		};
		const up = () => {
			el.classList.remove('drag');
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', up);
		};
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', up);
	});
}
bindGrip($<HTMLDivElement>('gripRail'), '--rail', 220, 380);
bindGrip($<HTMLDivElement>('gripInsp'), '--insp', 300, 560, true);

syncInspectorButtons();

// ---------- 引擎集成 ----------

let projectDir: FileSystemDirectoryHandle | null = null;
let installed: { installId: string; packageHash: string } | null = null;
let receiptTimer: number | null = null;

function engineStatus(state: string, log: string) {
	engineState.textContent = state;
	engineLog.textContent = log;
}

let target: EngineTarget = engineById(DEFAULT_ENGINE);

function renderEngine() {
	target = engineById(engineSel.value);
	engineSteps.textContent = `${statusLabel(target.status)} ${target.note}\n${target.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
	engineSteps.style.whiteSpace = 'pre-wrap';
	// 没有源码的目标不提供"安装"，只提供契约包
	installBtn.hidden = !target.hasSource || !pickerSupported();
	zipBtn.hidden = target.hasSource && pickerSupported();
	engineStatus(target.status === 'planned' ? '[PLANNED]' : '[READY]', target.hasSource ? '等待选择工目录。' : '该引擎只有契约，导出资产包后按步骤接入。');
}

async function installToProject() {
	if (!pickerSupported()) {
		engineStatus('[NO-PICKER]', '当前浏览器不支持目录写入，请下载扩展 ZIP 手工放进工程。');
		return;
	}
	try {
		// 必须在点击回调里同步调用，先 await 别的东西会失去用户激活
		const dir = await (window as unknown as { showDirectoryPicker: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({ mode: 'readwrite' });
		projectDir = dir;
		engineStatus('[WRITE]', `读取安装包 ${PACKAGE_FILES.length} 个文件…`);
		const files = await fetchPackage();
		const report = await installInto(dir, files, target.installPath);
		installed = { installId: report.installId, packageHash: report.packageHash };
		engineStatus('[WRITTEN]', `已写入 ${report.written.length} 个，未变 ${report.unchanged.length} 个。等待打开工程。`);
		startReceiptPolling();
	} catch (e) {
		const err = e as Error & { report?: { conflicts: string[] } };
		if (err.report?.conflicts?.length) {
			engineStatus('[CONFLICT]', `有 ${err.report.conflicts.length} 个文件被本地改过，未覆盖：${err.report.conflicts.slice(0, 3).join(', ')}`);
		} else if ((e as { name?: string }).name === 'AbortError') {
			engineStatus('[READY]', '已取消选择。');
		} else {
			engineStatus('[FAIL]', err.message);
		}
	}
}

function startReceiptPolling() {
	if (receiptTimer !== null) return;
	receiptTimer = window.setInterval(async () => {
		if (!projectDir || !installed || document.hidden) return;
		const raw = await readReceipt(projectDir);
		if (!raw) return;
		const verdict = judgeReceipt(raw, { installId: installed.installId, packageHash: installed.packageHash });
		if (!verdict.ok) { engineStatus('[STALE]', verdict.reason); return; }
		engineStatus(`[${verdict.status.toUpperCase()}]`, `引擎回执：${verdict.status}${(raw as { engine?: { pipeline?: string } }).engine?.pipeline ? ` · ${(raw as { engine: { pipeline: string } }).engine.pipeline}` : ''}`);
	}, 3000);
}

/** 没有适配源码的引擎：给契约包，让用户按 README 自己接。 */
async function downloadContractBundle() {
	if (!last || !lastAtlases) { engineStatus('[NO-ASSET]', '先烘焙一个模型，再导出契约包。'); return; }
	const toPng = (canvas: HTMLCanvasElement): Promise<Uint8Array> =>
		new Promise(resolve => canvas.toBlob(async b => resolve(new Uint8Array(await b!.arrayBuffer())), 'image/png'));
	const manifest = buildManifest(last.spec, input?.name ?? 'asset', lastAtlases.albedo, lastAtlases.normal);
	const readme = [
		`Impostor Studio · 契约包 · ${target.name}`,
		'',
		`状态 ${statusLabel(target.status)}：${target.note}`,
		'',
		'## 接入步骤',
		...target.steps.map((s, i) => `${i + 1}. ${s}`),
		'',
		'## 文件',
		'- impostor_data.json  ImpostorSpec（packed / silhouette / radius / center）',
		'- *.impostor          引擎无关清单（版本、方向域、图集、条带、通道、运行配置）',
		'- albedo_alpha.png    RGB sRGB，A 覆盖率',
		'- normal_depth.png    RGB 对象空间法线 n*0.5+0.5，A 深度 (Z-R)/2R，1 表示无效',
		'- impostor.glsl       参考材质（GLSL3）',
		'',
		'## 必须遵守的约定',
		'- 索引 k = j*grid + i，j 从图像底部数',
		'- 条带每行 4 bit，左 0..15/32，右 (q+17)/32，空行 (15,0)',
		'- albedo 已 sRGB 编码：GPU 采样通常自动解码，不要再手动解一次',
		'- 深度 1 是无效哨兵，视差查表要退回平面，不能当真实表面',
	].join('\n');
	const zip = buildZip([
		{ name: 'albedo_alpha.png', data: await toPng(canvases.albedo) },
		{ name: 'normal_depth.png', data: await toPng(canvases.normal) },
		{ name: 'impostor_data.json', data: new TextEncoder().encode(JSON.stringify(last.spec, null, 2)) },
		{ name: `${manifest.identity.assetId}.impostor`, data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
		{ name: 'impostor.glsl', data: new TextEncoder().encode(`// vert\n${IMPOSTOR_VERT}\n\n// frag\n${IMPOSTOR_FRAG}\n`) },
		{ name: 'README.txt', data: new TextEncoder().encode(readme) },
	]);
	const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = `impostor-${target.id}.zip`;
	a.click();
	URL.revokeObjectURL(url);
	engineStatus('[CONTRACT]', `已导出契约包：${target.name}`);
}

async function downloadExtensionZip() {
	if (!target.hasSource) { await downloadContractBundle(); return; }
	const files = await fetchPackage();
	const entries = files.map(f => ({ name: `${PACKAGE_ROOT}/${f.path}`, data: f.bytes }));
	const zip = buildZip(entries.concat([{ name: `${PACKAGE_ROOT}/package.json`, data: new TextEncoder().encode(JSON.stringify({ name: 'com.yedan.impostor-studio', version: '0.1.0', unity: '2022.3' }, null, 2)) }]));
	const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = 'com.yedan.impostor-studio.zip';
	a.click();
	URL.revokeObjectURL(url);
}

for (const e of ENGINES) {
	const o = document.createElement('option');
	o.value = e.id;
	o.textContent = `${e.name}`;
	engineSel.appendChild(o);
}
engineSel.value = DEFAULT_ENGINE;
engineSel.addEventListener('change', renderEngine);
renderEngine();

installBtn.addEventListener('click', () => void installToProject());
zipBtn.addEventListener('click', () => void downloadExtensionZip());
if (!pickerSupported()) {
	engineStatus('[NO-PICKER]', '当前浏览器不支持目录写入。下载扩展 ZIP，放到工程的对应目录。');
}

syncRange();
applyHudScale();
setStage('idle');
setDirty(false);

(window as unknown as Record<string, unknown>).__impostor = {
	convertFile: (f: File) => openFiles([f]),
	convertFiles: (fs: File[]) => openFiles(fs),
	lastResult: () => last,
	setMode: (m: PreviewMode) => {
		if (m === 'mesh') runtime.view = 'mesh';
		else { runtime.view = 'impostor'; const p = MODE_PRESETS[m]; if (p) { runtime.blend = p.blend; runtime.parallax = p.parallax; } }
		applyRuntime();
	},
	runtimeState: () => ({ view: runtime.view, blend: runtime.blend, parallax: runtime.parallax, cutout: runtime.cutout, fullCard: toggles.full }),
	setToggle: (key: 'wire' | 'ghost' | 'full' | 'grid', on: boolean) => { toggles[key] = on; applyToggles(); },
	hudScale: () => hudScale,
	setHudScale: (v: number) => { hudScale = Math.min(2, Math.max(1, v)); applyHudScale(); },
	setMips: (on: boolean) => preview.setMips(on),
	debugScene: () => (preview as unknown as { scene: unknown }).scene,
	lookFrom: (i: number, j: number) => { preview.lookFrom(i, j); },
	projectionState: () => preview.projectionState(),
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
	engine: () => ({ state: engineState.textContent, log: engineLog.textContent, picker: pickerSupported(), packageHash: packageHash([{ path: 'x', bytes: new Uint8Array([1]) }]) }),
	manifest: () => (last && lastAtlases ? buildManifest(last.spec, input?.name ?? 'asset', lastAtlases.albedo, lastAtlases.normal) : null),
	setLit: (on: boolean) => preview.setRuntime({ lit: on }),
	sampleNow: (u: number, v: number) => preview.sampleAt(u, v),
	samplePixel: (x: number, y: number) => {
		const c = document.querySelector('#preview > canvas') as HTMLCanvasElement;
		const tmp = document.createElement('canvas');
		tmp.width = c.width; tmp.height = c.height;
		const ctx = tmp.getContext('2d')!;
		ctx.drawImage(c, 0, 0);
		const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
		return [d[0], d[1], d[2], d[3]];
	},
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
	cameraPos: () => (preview as unknown as { camera: { position: { toArray: () => number[] } } }).camera.position.toArray().map((v) => Number(v.toFixed(4))),
	canvasSize: () => {
		const host = document.getElementById('preview')!;
		const c = host.querySelector(':scope > canvas')!;
		const hb = host.getBoundingClientRect();
		const cb = c.getBoundingClientRect();
		return { dpr: devicePixelRatio, host: [Math.round(hb.width), Math.round(hb.height)], css: [Math.round(cb.width), Math.round(cb.height)], buffer: [c.width, c.height] };
	},
};
