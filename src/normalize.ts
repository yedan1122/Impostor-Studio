// 归一化：capture sphere 与单位适配。纯几何，不碰渲染。
import * as THREE from 'three';

export type UnitScaleMode = 'auto' | 'manual' | 'off';
export type AxisPreset = 'y-up' | 'z-up';

export interface NormalizeOptions {
	unitScaleMode?: UnitScaleMode;
	manualUnitScale?: number;
	axis?: AxisPreset;
	capturePadding?: number;
}

export interface NormalizedSubject {
	root: THREE.Object3D;
	center: THREE.Vector3;
	radius: number;
	unitScale: number;
	height: number;
	warnings: string[];
}

const _v = new THREE.Vector3();

export function normalizeSubject(source: THREE.Object3D, opts: NormalizeOptions = {}): NormalizedSubject {
	const mode = opts.unitScaleMode ?? 'auto';
	const axis = opts.axis ?? 'y-up';
	const padding = opts.capturePadding ?? 1.0;
	const warnings: string[] = [];

	if (axis === 'z-up') source.rotateX(-Math.PI / 2);

	const root = new THREE.Group();
	root.add(source);
	root.updateMatrixWorld(true);

	const box = new THREE.Box3().setFromObject(root);
	if (box.isEmpty()) throw new Error('模型没有可用的几何');
	const height0 = box.max.y - box.min.y;

	let unitScale = 1;
	if (mode === 'auto') unitScale = height0 > 1e-6 ? 1 / height0 : 1;
	else if (mode === 'manual') unitScale = opts.manualUnitScale ?? 1;
	root.scale.setScalar(unitScale);
	root.updateMatrixWorld(true);

	const scaled = new THREE.Box3().setFromObject(root);
	const center = scaled.getCenter(new THREE.Vector3());
	const height = scaled.max.y - scaled.min.y;

	// 最远顶点，不是 bbox 对角顶点
	let far = 0;
	root.traverse(o => {
		const mesh = o as THREE.Mesh;
		if (!mesh.isMesh) return;
		const pos = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
		if (!pos) return;
		for (let i = 0; i < pos.count; i++) {
			_v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
			const d = _v.distanceTo(center);
			if (d > far) far = d;
		}
		if (!mesh.geometry.attributes.uv) warnings.push(`${mesh.name || '未命名网格'} 没有 uv`);
	});
	if (far === 0) throw new Error('capture sphere 半径为 0，模型可能只是一个点');

	return { root, center, radius: far * padding, unitScale, height, warnings };
}
