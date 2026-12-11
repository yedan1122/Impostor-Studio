// 轮廓 IoU：同一相机下，网格剪影与 impostor 剪影的重合度。
// 对应 docs/13-verify.md 第三节，判据取自参考实现。
import * as THREE from 'three';
import { runBake } from './run.ts';
import { createImpostor } from './runtime.ts';
import { toRGBA8 } from './postprocess.ts';
import { toTexture } from './preview.ts';

export interface IouResult {
	config: string;
	views: Array<{ elevationDeg: number; iou: number; areaA: number; areaB: number; bboxA: number[]; bboxB: number[] }>;
	mean: number;
	min: number;
}

const RES = 256;

export interface MeasureOptions {
	elevations?: number[];
	cutout?: number;
	dilateDepthPx?: number;
	dilateColorPx?: number;
}

export async function measureIoU(buffer: ArrayBuffer, opts: MeasureOptions = {}): Promise<IouResult[]> {
	const elevations = opts.elevations ?? [8, 22, 36, 50, 68];
	const cutout = opts.cutout ?? 0.4;
	const run = await runBake(buffer, {
		unitScaleMode: 'off', grid: 8, cellPx: 256, rows: 8, capturePadding: 1.0,
		dilateDepthPx: opts.dilateDepthPx ?? 40, dilateColorPx: opts.dilateColorPx ?? 16,
	});

	const albedo8 = toRGBA8(run.raw.albedo, true);
	const normal8 = toRGBA8(run.raw.normalDepth, false);
	const albedoTex = toTexture(albedo8, run.raw.size, true);
	const normalTex = toTexture(normal8, run.raw.size, false);

	const canvas = document.createElement('canvas');
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, premultipliedAlpha: false });
	renderer.setPixelRatio(1);
	renderer.setSize(RES, RES, false);
	renderer.setClearColor(0x000000, 0);
	renderer.autoClear = true;

	const rt = new THREE.WebGLRenderTarget(RES, RES, {
		format: THREE.RGBAFormat,
		type: THREE.UnsignedByteType,
		depthBuffer: true,
	});
	const buf = new Uint8Array(RES * RES * 4);

	const scene = new THREE.Scene();
	scene.add(run.scene);
	const impostor = createImpostor(run.spec, albedoTex, normalTex, { lit: false, cutout });
	scene.add(impostor.mesh);

	// 网格剪影必须走材质的 alpha 裁剪，否则叶卡会被当成实心矩形，剪影虚胖
	const silhouetteVertex = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
	const silhouetteFragment = `
		uniform sampler2D uMap; uniform float uCut;
		varying vec2 vUv;
		void main(){
			float a = uCut > 0.0 ? texture2D(uMap, vUv).a : 1.0;
			if (a < uCut) discard;
			gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
		}`;
	const silhouettes: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial; original: THREE.Material | THREE.Material[] }> = [];
	run.scene.traverse(o => {
		const mesh = o as THREE.Mesh;
		if (!mesh.isMesh) return;
		const srcMat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
		const mat = new THREE.ShaderMaterial({
			vertexShader: silhouetteVertex,
			fragmentShader: silhouetteFragment,
			side: THREE.DoubleSide,
			uniforms: { uMap: { value: srcMat?.map ?? null }, uCut: { value: srcMat?.map ? 0.5 : 0 } },
		});
		silhouettes.push({ mesh, mat, original: mesh.material });
	});
	const camera = new THREE.PerspectiveCamera(35, 1, run.radius * 0.1, run.radius * 40);
	const center = new THREE.Vector3().fromArray(run.spec.center);
	const dist = run.radius * 6.5;

	const mask = (): Uint8Array => {
		renderer.setRenderTarget(rt);
		renderer.clear(true, true, true);
		renderer.render(scene, camera);
		renderer.readRenderTargetPixels(rt, 0, 0, RES, RES, buf as unknown as Uint8Array);
		const a = new Uint8Array(RES * RES);
		for (let i = 0; i < RES * RES; i++) a[i] = buf[i * 4 + 3] > 127 ? 1 : 0;
		return a;
	};

	let azimuth = 0.7;
	const setView = (elevationDeg: number) => {
		const el = (elevationDeg * Math.PI) / 180;
		const az = azimuth;
		camera.position.set(
			center.x + Math.cos(el) * Math.cos(az) * dist,
			center.y + Math.sin(el) * dist,
			center.z + Math.cos(el) * Math.sin(az) * dist,
		);
		camera.up.set(0, 1, 0);
		camera.lookAt(center);
		camera.updateProjectionMatrix();
	};

	const configs: Array<{ name: string; blend: boolean; parallax: 0 | 1 | 2 }> = [
		{ name: 'nearest', blend: false, parallax: 0 },
		{ name: 'blend3', blend: true, parallax: 0 },
		{ name: 'parallax', blend: true, parallax: 1 },
		{ name: 'parallax2', blend: true, parallax: 2 },
	];

	// 连续环绕：36 个方位角，20° 仰角。均值会掩盖局部最坏角度，所以单独跑一遍
	const orbitViews: Array<{ elevationDeg: number; iou: number; areaA: number; areaB: number; bboxA: number[]; bboxB: number[] }> = [];
	const out: IouResult[] = [];
	for (const cfg of configs) {
		impostor.setOptions({ blend: cfg.blend, parallax: cfg.parallax, lit: false });
		const views: Array<{ elevationDeg: number; iou: number; areaA: number; areaB: number; bboxA: number[]; bboxB: number[] }> = [];
		for (const el of elevations) {
			azimuth = 0.7;
			setView(el);
			run.scene.visible = true;
			impostor.mesh.visible = false;
			for (const s2 of silhouettes) s2.mesh.material = s2.mat;
			const a = mask();
			for (const s2 of silhouettes) s2.mesh.material = s2.original;

			run.scene.visible = false;
			impostor.mesh.visible = true;
			const b = mask();

			let inter = 0, union = 0;
			for (let i = 0; i < a.length; i++) {
				if (a[i] || b[i]) union++;
				if (a[i] && b[i]) inter++;
			}
			const stats = (m: Uint8Array) => {
				let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
				for (let i = 0; i < m.length; i++) if (m[i]) {
					n++;
					const x = i % RES, y = (i - x) / RES;
					if (x < x0) x0 = x; if (x > x1) x1 = x;
					if (y < y0) y0 = y; if (y > y1) y1 = y;
				}
				return { n, bbox: [x0, y0, x1, y1] };
			};
			const sa = stats(a), sb = stats(b);
			views.push({ elevationDeg: el, iou: union ? inter / union : 0, areaA: sa.n, areaB: sb.n, bboxA: sa.bbox, bboxB: sb.bbox });
		}
		const ious = views.map(v => v.iou);
		out.push({ config: cfg.name, views, mean: ious.reduce((s, v) => s + v, 0) / ious.length, min: Math.min(...ious) });
	}

	// 环绕单独跑：同一材质配置下换 36 个方位
	impostor.setOptions({ blend: true, parallax: 1, lit: false });
	for (let k = 0; k < 36; k++) {
		azimuth = (k / 36) * Math.PI * 2;
		setView(20);
		run.scene.visible = true;
		impostor.mesh.visible = false;
		for (const s2 of silhouettes) s2.mesh.material = s2.mat;
		const a = mask();
		for (const s2 of silhouettes) s2.mesh.material = s2.original;
		run.scene.visible = false;
		impostor.mesh.visible = true;
		const b = mask();
		let inter = 0, union = 0;
		for (let i = 0; i < a.length; i++) { if (a[i] || b[i]) union++; if (a[i] && b[i]) inter++; }
		orbitViews.push({ elevationDeg: 20, iou: union ? inter / union : 0, areaA: 0, areaB: 0, bboxA: [], bboxB: [] });
	}
	const orbitIous = orbitViews.map(v => v.iou);
	out.push({ config: 'orbit36', views: orbitViews, mean: orbitIous.reduce((s, v) => s + v, 0) / 36, min: Math.min(...orbitIous) });

	impostor.dispose();
	rt.dispose();
	renderer.dispose();
	return out;
}

declare global {
	interface Window { __measureIoU: (url: string, opts?: unknown) => Promise<IouResult[]> }
}

window.__measureIoU = async (url: string, opts?: unknown) => {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`拉不到 ${url}`);
	return measureIoU(await res.arrayBuffer(), (opts ?? {}) as MeasureOptions);
};
