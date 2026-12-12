// 烘焙：grid² 个正交视角，写进两张 MRT 附件。
import * as THREE from 'three';
import type { RawBake } from './postprocess.ts';

export interface BakeOptions {
	grid: number;
	cellPx: number;
	rows: number;
	capturePadding?: number;
	stripAlpha?: number;
	dilateColorPx?: number;
	dilateDepthPx?: number;
}

export const DEFAULT_BAKE: Required<BakeOptions> = {
	grid: 8,
	cellPx: 256,
	rows: 8,
	capturePadding: 1.0,
	stripAlpha: 0.3,
	dilateColorPx: 16,
	dilateDepthPx: 40,
};

const VERT = /* glsl */ `
out vec2 vUv;
out vec3 vNormalObj;
out float vViewZ;
void main() {
	vUv = uv;
	// normal 是子网格局部空间；位置过 modelViewMatrix，法线必须用逆转置矩阵进同一空间。
	// 子网格带旋转或非均匀缩放时，不转换会得到方向错误的法线图集。
	vNormalObj = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
	vec4 mv = modelViewMatrix * vec4(position, 1.0);
	vViewZ = -mv.z;
	gl_Position = projectionMatrix * mv;
}
`;

// three 的 RawShaderMaterial 不会替我们声明 attribute，这里用 ShaderMaterial（它会注入默认 attribute 与矩阵）
const FRAG = /* glsl */ `
precision highp float;
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outNormalDepth;

in vec2 vUv;
in vec3 vNormalObj;
in float vViewZ;

uniform sampler2D uMap;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uRadius;
uniform bool uHasMap;
uniform float uAlphaCutoff;

vec3 srgbToLinear(vec3 c) {
	vec3 lo = c / 12.92;
	vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
	return mix(lo, hi, step(vec3(0.04045), c));
}

void main() {
	vec4 tex = uHasMap ? texture(uMap, vUv) : vec4(1.0);
	vec3 albedo = srgbToLinear(tex.rgb) * uColor;
	float alpha = tex.a * uOpacity;
	// 透明像素不能写深度，否则前面一片叶卡会挡住后面所有叶卡（烘焙阶段没有混合）
	// 低于运行时的 alphaTest 0.5 的像素永远不会显示，还会挡住后面的叶卡，直接丢
	if (alpha < uAlphaCutoff) discard;
	outAlbedo = vec4(albedo, clamp(alpha, 0.0, 1.0));
	outNormalDepth = vec4(normalize(vNormalObj) * 0.5 + 0.5, (vViewZ - uRadius) / (2.0 * uRadius));
}
`;

interface Swap {
	mesh: THREE.Mesh;
	original: THREE.Material | THREE.Material[];
}

/**
 * 让出主线程一次。烘焙循环原来是同步的，29 秒里浏览器连一帧都画不出来，进度条、取消、ETA 全部失效。
 * 不能用 setTimeout(0)：后台标签页会把定时器钳到 1 秒，一次烘焙就从 5 秒变成几分钟。
 * MessageChannel 的 postMessage 是宏任务，不参与定时器节流。
 */
const yieldChannel = new MessageChannel();
const yieldQueue: Array<() => void> = [];
yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
// Node 里这个端口会吊住事件循环，浏览器没有 unref，忽略即可
(yieldChannel.port1 as unknown as { unref?: () => void }).unref?.();
const yieldToUi = () => new Promise<void>(resolve => {
	yieldQueue.push(resolve);
	yieldChannel.port2.postMessage(0);
});

export async function bake(
	root: THREE.Object3D,
	opts: BakeOptions,
	center: THREE.Vector3,
	radius: number,
	onProgress?: (done: number, total: number) => void,
): Promise<RawBake> {
	const o = { ...DEFAULT_BAKE, ...opts };
	const size = o.grid * o.cellPx;

	const canvas = document.createElement('canvas');
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, premultipliedAlpha: true });
	renderer.setPixelRatio(1);
	renderer.setSize(size, size, false);
	renderer.autoClear = false;
	renderer.setClearColor(0x000000, 0);
	renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

	const rt = new THREE.WebGLRenderTarget(size, size, {
		count: 2,
		type: THREE.FloatType,
		format: THREE.RGBAFormat,
		minFilter: THREE.NearestFilter,
		magFilter: THREE.NearestFilter,
		wrapS: THREE.ClampToEdgeWrapping,
		wrapT: THREE.ClampToEdgeWrapping,
		depthBuffer: true,
		generateMipmaps: false,
	});

	const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, radius * 0.5, radius * 3.5);

	const swaps: Swap[] = [];
	const cache = new Map<string, THREE.ShaderMaterial>();

	const materialFor = (src: THREE.Material): THREE.ShaderMaterial => {
		const key = src.uuid;
		const hit = cache.get(key);
		if (hit) return hit;
		const anySrc = src as THREE.MeshStandardMaterial;
		const map = anySrc.map ?? null;
		if (map) {
			map.colorSpace = THREE.NoColorSpace; // 手动线性化，避免双重解码
			map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
		}
		const mat = new THREE.ShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: VERT,
			fragmentShader: FRAG,
			side: THREE.DoubleSide,
			uniforms: {
				uMap: { value: map },
				uColor: { value: (anySrc.color ?? new THREE.Color(0xffffff)).clone() },
				uOpacity: { value: anySrc.opacity ?? 1 },
				uRadius: { value: radius },
				uHasMap: { value: map !== null },
				uAlphaCutoff: { value: Math.max(anySrc.alphaTest ?? 0, 0.5) },
			},
		});
		cache.set(key, mat);
		return mat;
	};

	root.traverse(obj => {
		const mesh = obj as THREE.Mesh;
		if (!mesh.isMesh) return;
		const original = mesh.material;
		swaps.push({ mesh, original });
		mesh.material = Array.isArray(original) ? original.map(materialFor) : materialFor(original);
	});

	const d = new THREE.Vector3();
	const right = new THREE.Vector3();
	const up = new THREE.Vector3();
	const worldUp = new THREE.Vector3(0, 1, 0);

	try {
		renderer.setRenderTarget(rt);
		renderer.setScissorTest(true);
		let done = 0;
		for (let j = 0; j < o.grid; j++) {
			for (let i = 0; i < o.grid; i++) {
				const ex = (i / (o.grid - 1)) * 2 - 1;
				const ey = (j / (o.grid - 1)) * 2 - 1;
				const px = (ex + ey) / 2;
				const py = (ex - ey) / 2;
				d.set(px, 1 - Math.abs(px) - Math.abs(py), -py).normalize();

				right.copy(worldUp).cross(d).normalize();
				up.copy(d).cross(right);

				camera.position.copy(center).addScaledVector(d, 2 * radius);
				camera.up.copy(up);
				camera.lookAt(center);
				camera.updateProjectionMatrix();

				// 注意：viewport 的 y 从帧缓冲底部算，j 也自下而上
				const x = i * o.cellPx;
				const y = j * o.cellPx;
				renderer.setViewport(x, y, o.cellPx, o.cellPx);
				renderer.setScissor(x, y, o.cellPx, o.cellPx);
				renderer.clear(true, true, true);
				renderer.render(root, camera);

				done++;
				onProgress?.(done, o.grid * o.grid);
				// 每帧让一次主线程，进度条才画得出来，取消才点得到
				await yieldToUi();
			}
		}
		renderer.setScissorTest(false);

		const n = size * size * 4;
		const rawA = new Float32Array(n);
		const rawN = new Float32Array(n);
		renderer.readRenderTargetPixels(rt, 0, 0, size, size, rawA as unknown as Uint8Array, undefined, 0);
		renderer.readRenderTargetPixels(rt, 0, 0, size, size, rawN as unknown as Uint8Array, undefined, 1);

		// 帧缓冲自下而上，下游全部按左上角原点，翻一次
		const flip = (src: Float32Array): Float32Array => {
			const out = new Float32Array(n);
			const stride = size * 4;
			for (let y = 0; y < size; y++) {
				const from = (size - 1 - y) * stride;
				out.set(src.subarray(from, from + stride), y * stride);
			}
			return out;
		};

		return { size, grid: o.grid, rows: o.rows, cellPx: o.cellPx, albedo: flip(rawA), normalDepth: flip(rawN) };
	} finally {
		for (const s of swaps) s.mesh.material = s.original;
		for (const m of cache.values()) m.dispose();
		rt.dispose();
		renderer.dispose();
	}
}
