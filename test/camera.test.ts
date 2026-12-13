import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Preview, type PreviewMode } from '../src/preview.ts';
import type { RuntimeOptions } from '../src/runtime.ts';

type Vec3 = [number, number, number];

interface PreviewFields {
	camera: THREE.PerspectiveCamera;
	centerV: THREE.Vector3;
	radius: number;
	grid: number;
	blendOn: boolean;
	mode: PreviewMode;
	wire: boolean;
	ghost: boolean;
	ghostSwaps: [];
	source: THREE.Object3D | null;
	ground: { group: THREE.Object3D; axes: null };
	impostor: {
		mesh: THREE.Object3D;
		wireMesh: THREE.Object3D;
		setOptions: (opts: RuntimeOptions) => void;
	} | null;
}

/**
 * 无 WebGL 的边界测试：相机及矩阵计算使用真实 Three.js 对象，跳过 Preview 构造器，
 * 因而不创建 renderer、OrbitControls 或 RAF。impostor 只记录 setOptions 转交的值；
 * 这验证状态计算和参数保留，不代替浏览器中的 shader / 回调 / 截图验收。
 * 当前 Preview 的模型仅平移、相机无父节点，与生产代码的场景组织一致。
 */
function fixture() {
	const camera = new THREE.PerspectiveCamera(60, 1.5, 0.01, 1000);
	camera.position.set(12, 3, 4);
	camera.lookAt(12, 3, 3);
	const mesh = new THREE.Object3D();
	mesh.position.set(10, 1, 0);
	const options: RuntimeOptions = { blend: true, parallax: 1 };
	const preview: Preview = Object.create(Preview.prototype);
	const initial: PreviewFields = {
		camera,
		centerV: mesh.position.clone(),
		radius: 2,
		grid: 8,
		blendOn: true,
		mode: 'parallax',
		wire: false,
		ghost: false,
		ghostSwaps: [],
		source: new THREE.Object3D(),
		ground: { group: new THREE.Object3D(), axes: null },
		impostor: {
			mesh,
			wireMesh: new THREE.Object3D(),
			setOptions: opts => { Object.assign(options, opts); },
		},
	};
	Object.assign(preview, initial);
	return { preview, fields: preview as unknown as PreviewFields, camera, mesh, options };
}

function close(actual: number, expected: number, label: string, tolerance = 1e-10) {
	assert.ok(Number.isFinite(actual), `${label} 必须有限，收到 ${actual}`);
	assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}

function vectorClose(actual: Vec3, expected: Vec3, label: string) {
	for (let axis = 0; axis < 3; axis++) close(actual[axis], expected[axis], `${label}[${axis}]`);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test('相机快照：方向相对资产中心，距离使用资产半径单位', () => {
	const { preview, camera } = fixture();
	const before = camera.position.clone();
	const state = preview.projectionState();
	// 相机 (12,3,4)、中心 (10,1,0)、半径 2：相对位置为 (2,2,4)。
	vectorClose(state.direction, [1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)], '中心方向');
	close(state.distance, Math.sqrt(6), '半径单位距离');
	assert.equal(state.available, true);
	assert.equal(state.frames.grid, 8);
	assert.ok(camera.position.equals(before), '采集快照不能移动主相机');
});

test('真实光轴和正交基随观察目标与 roll 变化，不能用中心连线或 camera.up 代替', () => {
	const { preview, camera } = fixture();
	const original = preview.projectionState();
	vectorClose(original.forward, [0, 0, -1], '初始光轴');
	vectorClose(original.right, [1, 0, 0], '初始画面右方');
	vectorClose(original.up, [0, 1, 0], '初始画面上方');

	// 保持位置和模型不动，只把观察目标移向相机的 +X 方向。
	camera.lookAt(13, 3, 4);
	const panned = preview.projectionState();
	vectorClose(panned.direction, original.direction, '观察目标移动不改变中心方向');
	vectorClose(panned.forward, [1, 0, 0], '平移后的光轴');
	vectorClose(panned.right, [0, 0, 1], '平移后的画面右方');
	vectorClose(panned.up, [0, 1, 0], '平移后的画面上方');
	assert.ok(Math.abs(dot(panned.forward, panned.direction) + 1) > 0.1, '光轴不能被强制设为中心方向的反向');

	camera.rotateZ(Math.PI / 2);
	const rolled = preview.projectionState();
	vectorClose(rolled.forward, [1, 0, 0], 'roll 后光轴');
	vectorClose(rolled.right, [0, 1, 0], 'roll 后画面右方');
	vectorClose(rolled.up, [0, 0, -1], 'roll 后画面上方');
	for (const axis of [rolled.forward, rolled.right, rolled.up]) close(Math.hypot(...axis), 1, '单位基');
	close(dot(rolled.forward, rolled.right), 0, 'forward ⟂ right');
	close(dot(rolled.forward, rolled.up), 0, 'forward ⟂ up');
	close(dot(rolled.right, rolled.up), 0, 'right ⟂ up');
});

test('投影参数：垂直 FOV 包含 zoom，画幅比例取实际相机', () => {
	const { preview, camera } = fixture();
	close(preview.projectionState().verticalFov, 60, 'zoom=1 的垂直 FOV');
	camera.zoom = 2;
	camera.aspect = 2.4;
	camera.updateProjectionMatrix();
	const state = preview.projectionState();
	// 60° 视场的半角正切缩小到一半后，完整视场为 32.20422750397203°。
	close(state.verticalFov, 32.20422750397203, 'zoom=2 的有效垂直 FOV');
	close(state.aspect, 2.4, '实际画幅');
});

test('网格模式保留混合与视差设置，仍提供模拟采样', () => {
	for (const runtime of [{ blend: false, parallax: 0 }, { blend: true, parallax: 2 }] as const) {
		const { preview, fields, options } = fixture();
		preview.setRuntime(runtime);
		preview.setMode('mesh');
		const state = preview.projectionState();
		assert.equal(options.blend, runtime.blend);
		assert.equal(options.parallax, runtime.parallax);
		assert.equal(state.mode, 'mesh');
		assert.equal(state.available, true);
		assert.equal(state.frames.cells.length, runtime.blend ? 3 : 1);
		assert.equal(fields.source!.visible, true);
		assert.equal(fields.impostor!.mesh.visible, false);
	}
});

test('幽灵、网格与线框辅助操作不重置混合或视差参数', () => {
	for (const runtime of [{ blend: false, parallax: 0 }, { blend: true, parallax: 2 }] as const) {
		const { preview, options, fields } = fixture();
		preview.setRuntime(runtime);
		const actions: Array<[string, () => void]> = [
			['打开幽灵', () => preview.setGhost(true)],
			['关闭幽灵', () => preview.setGhost(false)],
			['关闭网格', () => preview.setGrid(false)],
			['打开网格', () => preview.setGrid(true)],
			['打开线框', () => preview.setWire(true)],
			['关闭线框', () => preview.setWire(false)],
		];
		for (const [label, action] of actions) {
			action();
			assert.equal(options.blend, runtime.blend, `${label} 改写了混合`);
			assert.equal(options.parallax, runtime.parallax, `${label} 改写了视差`);
			assert.equal(preview.activeFrames().cells.length, runtime.blend ? 3 : 1, `${label} 导致读数不同步`);
		}
		assert.equal(fields.ground.group.visible, true);
	}
});

test('接近正下方时 CPU 取帧遵守 GLSL 的 1e-6 分母下限', () => {
	const { preview, fields, camera, mesh } = fixture();
	mesh.position.set(0, 0, 0);
	fields.centerV.set(0, 0, 0);
	camera.position.set(1e-8, -1, 0);
	// 此已知方向下 GLSL 连续网格坐标为 (3.535,3.535)，不能误投到 (7,7)。
	// 预期为手算常量，不调用 encodeDirection 或复制 activeFrames 的计算来构造答案。
	const blended = preview.activeFrames();
	assert.deepEqual(blended.nearest, { i: 4, j: 4 });
	assert.deepEqual(blended.cells.map(({ i, j }) => [i, j]), [[3, 3], [3, 4], [4, 4]]);
	close(blended.cells[0].w, 0.465, 'A 权重');
	close(blended.cells[1].w, 0, 'B 权重');
	close(blended.cells[2].w, 0.535, 'C 权重');
	preview.setRuntime({ blend: false });
	assert.deepEqual(preview.activeFrames().cells, [{ i: 4, j: 4, w: 1 }]);
});

test('无资产时 available=false，退化相机位置不产生 NaN', () => {
	const { preview, fields, camera } = fixture();
	fields.impostor = null;
	fields.source = null;
	fields.centerV.set(0, 0, 0);
	camera.position.set(0, 0, 0);
	const state = preview.projectionState();
	assert.equal(state.available, false);
	close(state.distance, 0, '空载距离');
	vectorClose(state.direction, [0, 1, 0], '空载退化方向');
	for (const axis of [state.forward, state.right, state.up]) {
		assert.ok(axis.every(Number.isFinite), '空载相机基必须有限');
	}
});
