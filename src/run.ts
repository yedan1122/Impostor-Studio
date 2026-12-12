// 一次完整的转换：ArrayBuffer -> 图集 + ImpostorSpec。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { checkBudget } from './limits.ts';
import { normalizeSubject, type AxisPreset, type UnitScaleMode } from './normalize.ts';
import { bake, DEFAULT_BAKE, type BakeOptions } from './bake.ts';
import { areaShares, dilate, fillDepth, stripBounds, unPremultiply, type RawBake } from './postprocess.ts';
import { validateSpec, type ImpostorSpec } from './spec.ts';

export type RunStage = 'read' | 'parse' | 'bake' | 'color' | 'depth' | 'bounds' | 'assemble';

export interface RunOptions extends Partial<BakeOptions> {
	unitScaleMode?: UnitScaleMode;
	axis?: AxisPreset;
	format?: string;
	siblings?: File[];
	/** 资产默认运行配置，写进 spec；导出与引擎导入都以它为准。 */
	runtime?: { blend: boolean; cutout: number; parallaxSteps: 0 | 1 | 2; mips: boolean };
	/** 阶段回调：解析 / 采集 / 整理图集 / 装配，界面据此显示真实进度。 */
	onStage?: (stage: RunStage) => void;
	/** 返回 true 就在下一个阶段边界抛出 AbortError。同步段内部无法打断，只能等它结束。 */
	shouldAbort?: () => boolean;
	onProgress?: (done: number, total: number) => void;
}

export interface RunResult {
	scene: THREE.Object3D;
	raw: RawBake;
	packed: Array<[number, number]>;
	silhouette: number[];
	spec: ImpostorSpec;
	shares: { opaque: number; strips: number };
	center: [number, number, number];
	radius: number;
	height: number;
	unitScale: number;
	warnings: string[];
}

// r186 的 Loader.Handlers 已经没了，TGA 要走 LoadingManager.addHandler
function registerTga(manager: THREE.LoadingManager) {
	manager.addHandler(/\.tga$/i, new TGALoader());
}

/** 文件名 -> File 的索引，见 docs/03-texture-resolver.md */
export function buildFileMap(files: File[]): Map<string, string> {
	const map = new Map<string, string>();
	for (const f of files) {
		const name = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
		const norm = name.replace(/\\/g, '/').toLowerCase();
		if (!map.has(norm)) map.set(norm, URL.createObjectURL(f));
		const base = norm.split('/').pop()!;
		if (!map.has(base)) map.set(base, URL.createObjectURL(f));
	}
	return map;
}

function resolveUrl(map: Map<string, string>, ref: string): string | null {
	const norm = decodeURIComponent(ref).replace(/\\/g, '/').toLowerCase();
	if (map.has(norm)) return map.get(norm)!;
	const base = norm.split('/').pop()!;
	if (map.has(base)) return map.get(base)!;
	const stem = base.replace(/\.[^.]+$/, '');
	for (const [k, v] of map) if (k.split('/').pop()!.replace(/\.[^.]+$/, '') === stem) return v;
	return null;
}

/** 等纹理真的加载完。OBJ 与 FBX 的材质都是异步加载贴图的，不等就会烤出一片透明。 */
function awaitLoads(manager: THREE.LoadingManager, ms = 8000): Promise<void> {
	return new Promise(resolve => {
		let done = false;
		const finish = () => { if (!done) { done = true; resolve(); } };
		manager.onLoad = finish;
		setTimeout(finish, ms);
	});
}

export interface LoadOptions {
	siblings?: File[];
}

export async function loadModel(buffer: ArrayBuffer, format: string, opts: LoadOptions = {}): Promise<THREE.Object3D> {
	const siblings = opts.siblings ?? [];
	const fileMap = buildFileMap(siblings);
	const manager = new THREE.LoadingManager();
	manager.setURLModifier(url => resolveUrl(fileMap, url) ?? url);
	registerTga(manager);

	if (format === 'obj') {
		const objText = new TextDecoder().decode(buffer);
		const mtlFile = siblings.find(f => /\.mtl$/i.test(f.name));
		let materials: MTLLoader.MaterialCreator | undefined;
		const loads = awaitLoads(manager);
		if (mtlFile) {
			const mtlLoader = new MTLLoader(manager);
			materials = mtlLoader.parse(await mtlFile.text(), '');
			materials.preload();
		}
		const objLoader = new OBJLoader(manager);
		if (materials) objLoader.setMaterials(materials);
		const group = objLoader.parse(objText);
		await loads;
		return group;
	}

	if (format === 'fbx') {
		const loads = awaitLoads(manager);
		const loader = new FBXLoader(manager);
		loader.setResourcePath('');
		const group = loader.parse(buffer, '');
		await loads;
		return group;
	}

	const loader = new GLTFLoader(manager);
	const gltf = await loader.parseAsync(buffer, '');
	return gltf.scene;
}

export async function runBake(buffer: ArrayBuffer, opts: RunOptions = {}): Promise<RunResult> {
	opts.onStage?.('parse');
	const scene = await loadModel(buffer, opts.format ?? 'glb', { siblings: opts.siblings });
	if (opts.shouldAbort?.()) throw ABORT();
	return runBakeScene(scene, opts);
}

/** 已经拿到 Object3D 时的入口。注意：normalize 会就地改这个对象。 */
const ABORT = () => new DOMException('cancelled', 'AbortError');

export async function runBakeScene(scene: THREE.Object3D, opts: RunOptions = {}): Promise<RunResult> {
	const o = { ...DEFAULT_BAKE, ...opts };
	const check = () => { if (opts.shouldAbort?.()) throw ABORT(); };
	const verdict = checkBudget(o.grid, o.cellPx);
	if (verdict.level === 'reject') throw new Error(verdict.reason);
	const subject = normalizeSubject(scene, {
		unitScaleMode: opts.unitScaleMode ?? 'auto',
		axis: opts.axis ?? 'y-up',
		capturePadding: o.capturePadding,
	});

	check();
	opts.onStage?.('bake');
	const raw = await bake(subject.root, o, subject.center, subject.radius, opts.onProgress);
	check();

	opts.onStage?.('color');
	unPremultiply(raw.albedo);
	// 空像素的深度先标成 1（= 无效哨兵），再由 fillDepth 从实心邻居补。
	// 不清成 0：0 是球面正面的合法深度，视差会把背景当成实体拉进来。
	const pxCount = raw.albedo.length / 4;
	for (let i = 0; i < pxCount; i++) {
		if (raw.albedo[i * 4 + 3] <= 0.004) raw.normalDepth[i * 4 + 3] = 1;
	}
	dilate(raw.albedo, raw.size, o.dilateColorPx, 3, o.grid);
	check();
	opts.onStage?.('depth');
	fillDepth(raw.normalDepth, raw.size, o.dilateDepthPx, raw.albedo, o.grid);
	check();

	opts.onStage?.('bounds');

	const { packed, silhouette } = stripBounds(raw, o.stripAlpha);
	const shares = areaShares(raw, packed, o.stripAlpha);
	check();
	opts.onStage?.('assemble');

	const spec = validateSpec({
		version: 1,
		grid: raw.grid,
		rows: raw.rows,
		radius: subject.radius,
		center: [subject.center.x, subject.center.y, subject.center.z],
		packed,
		silhouette,
		atlas: { cellPx: raw.cellPx, albedo: 'albedo_alpha.png', normalDepth: 'normal_depth.png' },
		parallaxSteps: opts.runtime?.parallaxSteps ?? 1,
		runtime: opts.runtime ?? { blend: true, cutout: 0.4, parallaxSteps: 1, mips: true },
		source: {
			format: opts.format ?? 'glb',
			unitScale: subject.unitScale,
			unitScaleMode: opts.unitScaleMode ?? 'auto',
		},
	});

	return {
		scene: subject.root,
		raw,
		packed,
		silhouette,
		spec,
		shares,
		center: [subject.center.x, subject.center.y, subject.center.z],
		radius: subject.radius,
		height: subject.height,
		unitScale: subject.unitScale,
		warnings: subject.warnings,
	};
}
