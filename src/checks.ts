// M2/M3 的验收钩子：导出回读、预算矩阵、格式等价。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { runBake, runBakeScene, loadModel } from './run.ts';
import { exportGLB } from './export.ts';
import { toRGBA8 } from './postprocess.ts';
import { checkBudget } from './limits.ts';
import type { ImpostorSpec } from './spec.ts';

const BASE = { unitScaleMode: 'off' as const, grid: 8, cellPx: 256, rows: 8, capturePadding: 1.0 };

window.__budgetMatrix = () =>
	[[4, 128], [4, 256], [8, 128], [8, 256], [8, 512], [16, 256], [16, 512]].map(([grid, cellPx]) => ({
		grid, cellPx, ...checkBudget(grid, cellPx),
	}));

window.__exportCheck = async (url: string, opts: { runtime?: { blend: boolean; cutout: number; parallaxSteps: 0 | 1 | 2; mips: boolean } } = {}) => {
	const buffer = await (await fetch(url)).arrayBuffer();
	const run = await runBake(buffer, { ...BASE, ...(opts.runtime ? { runtime: opts.runtime } : {}) });
	const albedo = toRGBA8(run.raw.albedo, true);
	const normal = toRGBA8(run.raw.normalDepth, false);
	const glb = await exportGLB(run.spec, albedo, normal, run.raw.size);

	const reload = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '');
	let extras: ImpostorSpec | null = null;
	let meshCount = 0;
	let uvCount = 0;
	let posCount = 0;
	reload.scene.traverse(o => {
		const m = o as THREE.Mesh;
		if (!m.isMesh) return;
		meshCount++;
		const e = (m.userData as { impostor?: ImpostorSpec }).impostor;
		if (e && !extras) extras = e;
		uvCount = m.geometry.attributes.uv?.count ?? 0;
		posCount = m.geometry.attributes.position?.count ?? 0;
	});
	const expected = JSON.stringify(run.spec);
	return {
		glbBytes: glb.byteLength,
		meshCount, uvCount, posCount,
		hasSpec: extras !== null,
		specEqual: extras ? JSON.stringify(extras) === expected : false,
		expectedRows: run.spec.rows,
		images: (reload.parser?.json as { images?: unknown[] })?.images?.length ?? 0,
		extrasKeys: extras ? Object.keys(extras) : [],
		extrasRuntime: extras?.runtime ?? null,
	};
};

window.__measure = async () => {
	const pngBytes = (rgba: Uint8Array, size: number): Promise<number> => new Promise(resolve => {
		const c = document.createElement('canvas');
		c.width = c.height = size;
		c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), size, size), 0, 0);
		c.toBlob(b => resolve(b?.size ?? 0), 'image/png');
	});

	const timings: Array<{ grid: number; cellPx: number; ms: number }> = [];
	const treeBuf = await (await fetch('/artifacts/ref/subject.glb')).arrayBuffer();
	for (const [grid, cellPx] of [[4, 128], [8, 256], [16, 256]] as const) {
		const t0 = performance.now();
		await runBake(treeBuf, { ...BASE, grid, cellPx });
		timings.push({ grid, cellPx, ms: performance.now() - t0 });
	}

	const sizes: Array<{ name: string; grid: number; cellPx: number; albedo: number; normal: number }> = [];
	const models: Array<{ name: string; url: string; format: string; siblings?: File[] }> = [
		{ name: 'CommonTree_1.glb', url: '/artifacts/ref/subject.glb', format: 'glb' },
		{ name: 'stanford-bunny.fbx', url: '/artifacts/fixtures/bunny.fbx', format: 'fbx' },
		{ name: 'cube.obj', url: '/artifacts/fixtures/cube.obj', format: 'obj', siblings: [] },
	];
	for (const m of models) {
		const buf = await (await fetch(m.url)).arrayBuffer();
		const run = await runBake(buf, { ...BASE, format: m.format, siblings: m.siblings });
		sizes.push({
			name: m.name, grid: run.spec.grid, cellPx: run.spec.atlas.cellPx,
			albedo: await pngBytes(toRGBA8(run.raw.albedo, true), run.raw.size),
			normal: await pngBytes(toRGBA8(run.raw.normalDepth, false), run.raw.size),
		});
	}

	return { timings, sizes };
};

window.__textureCheck = async () => {
	const [objBuf, mtlText, pngBuf] = await Promise.all([
		fetch('/artifacts/fixtures/cube.obj').then(r => r.arrayBuffer()),
		fetch('/artifacts/fixtures/cube.mtl').then(r => r.text()),
		fetch('/artifacts/fixtures/checker.png').then(r => r.arrayBuffer()),
	]);
	const siblings = [new File([mtlText], 'cube.mtl'), new File([pngBuf], 'checker.png')];
	const run = await runBake(objBuf, { ...BASE, siblings, format: 'obj' });
	// 贴图没解析出来就是一片纯色；棋盘会在不透明像素里留下明显的方差
	let n = 0, sum = 0, sum2 = 0;
	for (let i = 0; i < run.raw.albedo.length; i += 4) {
		if (run.raw.albedo[i + 3] < 0.5) continue;
		const l = (run.raw.albedo[i] + run.raw.albedo[i + 1] + run.raw.albedo[i + 2]) / 3;
		n++; sum += l; sum2 += l * l;
	}
	const mean = n ? sum / n : 0;
	const sd = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0;
	return { opaque: run.shares.opaque, meanLuma: mean, sdLuma: sd, samples: n };
};

window.__formatCheck = async (objUrl: string, mtlUrl: string) => {
	const objBuf = await (await fetch(objUrl)).arrayBuffer();
	const mtlText = await (await fetch(mtlUrl)).text();
	const mtlFile = new File([mtlText], 'cube.mtl');

	const sceneA = await loadModel(objBuf, 'obj', { siblings: [mtlFile] });
	// 比的是几何：导出前把材质换成无贴图的，避免 blob 纹理进 GLTFExporter
	sceneA.traverse(o => {
		const m = o as THREE.Mesh;
		if (m.isMesh) m.material = new THREE.MeshStandardMaterial({ color: 0xffffff });
	});
	const exporter = new GLTFExporter();
	const glb = (await exporter.parseAsync(sceneA, { binary: true })) as ArrayBuffer;

	const specA = await runBakeScene(sceneA, BASE);
	const specB = await runBake(glb, BASE);

	let diff = 0, total = 0;
	for (let k = 0; k < specA.packed.length; k++) {
		for (let row = 0; row < 8; row++) {
			for (const side of [0, 1]) {
				const a = (specA.packed[k]?.[side] ?? 0) >>> (row * 4) & 15;
				const b = (specB.packed[k]?.[side] ?? 0) >>> (row * 4) & 15;
				if (a !== b) diff++;
				total++;
			}
		}
	}
	return {
		objRadius: specA.radius, glbRadius: specB.radius,
		radiusRel: Math.abs(specA.radius - specB.radius) / specA.radius,
		diffRate: diff / total,
		objUnitScaleMode: specA.spec.source.unitScaleMode,
		glbBytes: glb.byteLength,
	};
};

declare global {
	interface Window {
		__budgetMatrix: () => Array<{ grid: number; cellPx: number; level: string }>;
		__exportCheck: (url: string) => Promise<Record<string, unknown>>;
		__formatCheck: (objUrl: string, mtlUrl: string) => Promise<Record<string, unknown>>;
		__textureCheck: () => Promise<{ opaque: number; meanLuma: number; sdLuma: number; samples: number }>;
		__measure: () => Promise<{ timings: Array<{ grid: number; cellPx: number; ms: number }>; sizes: Array<{ name: string; albedo: number; normal: number }> }>;
	}
}
