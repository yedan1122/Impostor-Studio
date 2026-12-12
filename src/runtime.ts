// 运行时：条带网格 + 八面体 impostor 材质（GLSL3）。
// 数据全部来自 ImpostorSpec，材质不读全局状态。
import * as THREE from 'three';
import type { ImpostorSpec } from './spec.ts';

export interface RuntimeOptions {
	blend?: boolean;      // false = 最近帧
	parallax?: 0 | 1 | 2; // 0 = 平面查表，1/2 = 视差迭代步数
	cutout?: number;      // 运行时 alphaTest
	wire?: boolean;       // 画出条带边界
	fullCard?: boolean;   // 诊断：不裁条带
	lit?: boolean;        // 是否用图集法线做一点方向光
}

export const IMPOSTOR_VERT = /* glsl */ `
precision highp float;

out vec2 vSideRowTop;   // x = side 0/1, y = row*2 + top
out vec2 vLocal;        // 条带内局部坐标 0..1，线框用
out vec3 vP;
out vec3 vCellA;
out vec3 vCellB;
out vec3 vCellC;        // xy = frame 索引, z = 权重
out vec3 vBase;         // 帧基：right / up

uniform sampler2D uBounds;
uniform sampler2D uSil;
uniform float uRadius;
uniform float uBlend;
uniform float uNoCut;
uniform mat4 uInvModel;
uniform int uGrid;
uniform int uRows;

const vec3 UP = vec3(0.0, 1.0, 0.0);
const float G1_EPS = 1e-4;

vec3 frameDir(vec2 ij) {
	float g1 = float(uGrid - 1);
	vec2 e = ij / g1;
	vec2 p = vec2(e.x + e.y - 1.0, e.x - e.y);
	vec3 b = vec3(p.x, p.y, 1.0 - abs(p.x) - abs(p.y));
	return normalize(vec3(b.x, b.z, -b.y));
}

void basisOf(vec2 ij, out vec3 f, out vec3 r, out vec3 u) {
	f = frameDir(ij);
	r = normalize(cross(UP, f));
	u = cross(f, r);
}

vec2 rowOwn(int slot, int row) {
	vec4 bt = texelFetch(uBounds, ivec2(slot, 0), 0);
	uint lw = uint(bt.x) | (uint(bt.y) << 16u);
	uint rw = uint(bt.z) | (uint(bt.w) << 16u);
	vec2 own = vec2(
		float((lw >> uint(row * 4)) & 15u) / 32.0,
		(float((rw >> uint(row * 4)) & 15u) + 17.0) / 32.0
	);
	bool empty = ((lw >> uint(row * 4)) & 15u) == 15u && ((rw >> uint(row * 4)) & 15u) == 0u;
	return empty ? vec2(1.0, 0.0) : own;
}

/**
 * 一行在某个帧里能覆盖到的水平范围。
 * 相邻帧绕视线轴有相对旋转（roll）时，同一行不再对应同一块内容，
 * 所以按报告 6.4 取两个保守界的交集：本行加邻行并按 sinRoll 外扩，以及剪影圆在该行高度的弦。
 */
void rowBounds(float slot, int row, float sinRoll, out vec2 edges, out float sil) {
	int slotI = int(slot);
	vec2 own = rowOwn(slotI, row);
	vec2 near = vec2(
		min(own.x, min(rowOwn(slotI, max(row - 1, 0)).x, rowOwn(slotI, min(row + 1, uRows - 1)).x)),
		max(own.y, max(rowOwn(slotI, max(row - 1, 0)).y, rowOwn(slotI, min(row + 1, uRows - 1)).y))
	);
	vec2 set = sinRoll > 0.01 ? near : own;
	float grow = sinRoll * 0.5;
	vec2 wide = set.x > set.y ? set : vec2(set.x - grow, set.y + grow);
	vec2 rows = sinRoll > 0.24 ? vec2(0.0, 1.0) : wide;

	sil = texelFetch(uSil, ivec2(slotI, 0), 0).r;
	float rowLo = float(row) / float(uRows) - 0.5;
	float rowHi = float(row + 1) / float(uRows) - 0.5;
	float rowDist = max(0.0, max(rowLo, -rowHi));
	float halfChord = sqrt(max(sil * sil - rowDist * rowDist, 0.0));
	vec2 circle = sil > rowDist ? vec2(0.5 - halfChord, 0.5 + halfChord) : vec2(1.0, 0.0);

	edges = vec2(max(rows.x, circle.x), min(rows.y, circle.y));
}

void main() {
	vSideRowTop = vec2(uv.x, uv.y);

	float side = uv.x;
	float rowF = floor(uv.y * 0.5);
	float top = uv.y - rowF * 2.0;
	float ys = (rowF + top) / float(uRows);

	// 相机方向（对象空间）
	vec3 d = normalize((uInvModel * vec4(cameraPosition, 1.0)).xyz);

	// hemi-octahedral 编码
	vec3 b = vec3(d.x, -d.z, max(d.y, 0.0));
	float s = abs(b.x) + abs(b.y) + b.z;
	vec2 p = b.xy / max(s, 1e-6);
	vec2 g = vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5;
	vec2 grid = g * float(uGrid - 1);

	float g1 = float(uGrid - 1);
	vec2 base = clamp(floor(grid), vec2(0.0), vec2(g1 - 1.0));
	vec2 t = clamp(grid - base, 0.0, 1.0);
	vec2 nearest = clamp(round(grid), vec2(0.0), vec2(g1));

	bool blending = uBlend > 0.5;
	vec2 ijA = blending ? base : nearest;
	vec2 ijB = blending ? base + vec2(t.x > t.y ? 1.0 : 0.0, t.x > t.y ? 0.0 : 1.0) : nearest;
	vec2 ijC = blending ? base + vec2(1.0, 1.0) : nearest;
	vec3 w = blending
		? vec3(1.0 - max(t.x, t.y), abs(t.x - t.y), min(t.x, t.y))
		: vec3(1.0, 0.0, 0.0);

	// 卡片朝向相机
	vec3 rightC = normalize(cross(UP, d + vec3(1e-4, 0.0, 0.0)));
	vec3 upC = cross(d, rightC);

	// 三帧基
	vec3 fA, rA, uA, fB, rB, uB, fC, rC, uC;
	basisOf(ijA, fA, rA, uA);
	basisOf(ijB, fB, rB, uB);
	basisOf(ijC, fC, rC, uC);

	// 条带：三帧取并，含 roll 处理
	float sinRollA = sqrt(max(1.0 - pow(dot(normalize(rA - d * dot(rA, d) + rightC * G1_EPS), rightC), 2.0), 0.0));
	float sinRollB = sqrt(max(1.0 - pow(dot(normalize(rB - d * dot(rB, d) + rightC * G1_EPS), rightC), 2.0), 0.0));
	float sinRollC = sqrt(max(1.0 - pow(dot(normalize(rC - d * dot(rC, d) + rightC * G1_EPS), rightC), 2.0), 0.0));

	int slotA = int(ijA.y) * uGrid + int(ijA.x);
	int slotB = int(ijB.y) * uGrid + int(ijB.x);
	int slotC = int(ijC.y) * uGrid + int(ijC.x);
	int rowI = int(rowF);

	vec2 eA, eB, eC; float silA, silB, silC;
	rowBounds(float(slotA), rowI, sinRollA, eA, silA);
	rowBounds(float(slotB), rowI, sinRollB, eB, silB);
	rowBounds(float(slotC), rowI, sinRollC, eC, silC);

	vec2 left = min(eA, min(eB, eC));
	vec2 right = max(eA, max(eB, eC));
	float margin = 1.0 / 32.0;
	float xL = left.x - margin;
	float xR = right.y + margin;
	// 诊断用：uNoCut=1 时保留整张卡片，用来判断异常是几何覆盖还是采样
	float xCut = (xL > xR) ? 0.5 : clamp(mix(xL, xR, side), 0.0, 1.0);
	float x = uNoCut > 0.5 ? side : xCut;

	vec3 P = rightC * ((x * 2.0 - 1.0) * uRadius) + upC * ((ys * 2.0 - 1.0) * uRadius);

	vLocal = vec2(uv.x, ys);   // x 用条带内 0..1（uv.x 就是左右顶点），不是整帧坐标
	vP = P;
	vCellA = vec3(ijA, w.x);
	vCellB = vec3(ijB, w.y);
	vCellC = vec3(ijC, w.z);
	vBase = vec3(0.0);

	gl_Position = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
}
`;

export const IMPOSTOR_FRAG = /* glsl */ `
precision highp float;

in vec2 vSideRowTop;
in vec3 vP;
in vec3 vCellA;
in vec3 vCellB;
in vec3 vCellC;

uniform sampler2D uAlbedo;
uniform sampler2D uNormalDepth;
uniform sampler2D uBounds;
uniform sampler2D uSil;
uniform float uRadius;
uniform float uCutout;
uniform float uParallaxOn;
uniform int uSteps;
uniform float uLit;
uniform vec3 uLightDir;
uniform float uOrtho;      // 1 = 正交相机，视线方向处处相同
uniform vec3 uViewDirObj;  // 正交时相机朝向在对象空间的方向
uniform float uMaxGrad;
uniform mat4 uInvModel;
uniform mat4 uModel;
uniform int uGrid;
uniform int uRows;

out vec4 fragColor;

const vec3 UP = vec3(0.0, 1.0, 0.0);

vec3 frameDir(vec2 ij) {
	float g1 = float(uGrid - 1);
	vec2 e = ij / g1;
	vec2 p = vec2(e.x + e.y - 1.0, e.x - e.y);
	vec3 b = vec3(p.x, p.y, 1.0 - abs(p.x) - abs(p.y));
	return normalize(vec3(b.x, b.z, -b.y));
}

void basisOf(vec2 ij, out vec3 f, out vec3 r, out vec3 u) {
	f = frameDir(ij);
	r = normalize(cross(UP, f));
	u = cross(f, r);
}

vec3 linearToSrgb(vec3 c) {
	vec3 lo = c * 12.92;
	vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
	return mix(lo, hi, step(vec3(0.0031308), c));
}

// 图集是一个 cell 一个视角，mip 太深会把隔壁视角糊进来。
// 把梯度卡在一个 cell 的安全范围内，mip 最多到 32 像素。
vec4 sampleClamped(sampler2D t, vec2 uv, vec2 gx, vec2 gy) {
	float m = max(length(gx), length(gy));
	float s = m > 1e-6 ? min(1.0, uMaxGrad / m) : 1.0;
	return textureGrad(t, uv, gx * s, gy * s);
}

vec3 srgbToLinear(vec3 c) {
	vec3 lo = c / 12.92;
	vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
	return mix(lo, hi, step(vec3(0.04045), c));
}

vec2 atlasUV(vec2 cell, vec2 q) {
	return (cell + clamp(q, 0.002, 0.998)) / float(uGrid);
}

vec2 project(vec3 P, vec3 v, vec3 f, vec3 r, vec3 u) {
	vec3 Pk = P - v * (dot(P, f) / max(dot(v, f), 0.05));
	return vec2(dot(Pk, r), dot(Pk, u)) / (2.0 * uRadius) + 0.5;
}

vec2 offsetOf(vec3 v, vec3 f, vec3 r, vec3 u) {
	return vec2(dot(v, r), dot(v, u)) / max(dot(v, f), 0.05);
}

void main() {
	vec3 camObj = (uInvModel * vec4(cameraPosition, 1.0)).xyz;
	// 透视用逐点射线；正交相机没有会聚点，视线处处平行
	vec3 v = uOrtho > 0.5 ? normalize(uViewDirObj) : normalize(camObj - vP);

	vec3 fA, rA, uA, fB, rB, uB, fC, rC, uC;
	basisOf(vCellA.xy, fA, rA, uA);
	basisOf(vCellB.xy, fB, rB, uB);
	basisOf(vCellC.xy, fC, rC, uC);

	vec2 uvA = project(vP, v, fA, rA, uA);
	vec2 uvB = project(vP, v, fB, rB, uB);
	vec2 uvC = project(vP, v, fC, rC, uC);

	vec2 gxA = dFdx(uvA) / float(uGrid), gyA = dFdy(uvA) / float(uGrid);
	vec2 gxB = dFdx(uvB) / float(uGrid), gyB = dFdy(uvB) / float(uGrid);
	vec2 gxC = dFdx(uvC) / float(uGrid), gyC = dFdy(uvC) / float(uGrid);

	if (uParallaxOn > 0.5) {
		vec2 offA = offsetOf(v, fA, rA, uA);
		vec2 offB = offsetOf(v, fB, rB, uB);
		vec2 offC = offsetOf(v, fC, rC, uC);
		// 不动点迭代：uv = uv0 + off*(0.5 - depth(uv))。每一轮都从 uv0 出发，
		// 不能让偏移累加，累加会越走越远（第一版就是这么错的，IoU 从 0.92 掉到 0.85）
		vec2 uv0A = uvA, uv0B = uvB, uv0C = uvC;
		for (int i = 0; i < 2; i++) {
			if (i > 0 && uSteps < 2) break;
			float dA = textureGrad(uNormalDepth, atlasUV(vCellA.xy, uvA), gxA, gyA).a;
			float dB = textureGrad(uNormalDepth, atlasUV(vCellB.xy, uvB), gxB, gyB).a;
			float dC = textureGrad(uNormalDepth, atlasUV(vCellC.xy, uvC), gxC, gyC).a;
			// 1 是「没有有效深度」的哨兵：背景不该参与视差，退回平面查表
			dA = dA < 0.999 ? dA : 0.5;
			dB = dB < 0.999 ? dB : 0.5;
			dC = dC < 0.999 ? dC : 0.5;
			uvA = uv0A + offA * (0.5 - dA);
			uvB = uv0B + offB * (0.5 - dB);
			uvC = uv0C + offC * (0.5 - dC);
		}
	}

	vec4 cA = sampleClamped(uAlbedo, atlasUV(vCellA.xy, uvA), gxA, gyA);
	vec4 cB = sampleClamped(uAlbedo, atlasUV(vCellB.xy, uvB), gxB, gyB);
	vec4 cC = sampleClamped(uAlbedo, atlasUV(vCellC.xy, uvC), gxC, gyC);

	vec2 inA = step(vec2(0.0), uvA) * step(uvA, vec2(1.0));
	vec2 inB = step(vec2(0.0), uvB) * step(uvB, vec2(1.0));
	vec2 inC = step(vec2(0.0), uvC) * step(uvC, vec2(1.0));

	float aA = cA.a * inA.x * inA.y * vCellA.z;
	float aB = cB.a * inB.x * inB.y * vCellB.z;
	float aC = cC.a * inC.x * inC.y * vCellC.z;
	float alpha = aA + aB + aC;
	if (alpha < uCutout) discard;
	// 不要再手动解码：纹理标了 SRGBColorSpace，three 用 SRGB8_ALPHA8 上传，采样时 GPU 已经解码。
	// 之前这里又调了一次 srgbToLinear，等于解码两次，画面整体偏暗。
	vec3 rgb = (cA.rgb * aA + cB.rgb * aB + cC.rgb * aC) / max(alpha, 1e-4);

	if (uLit > 0.5) {
		vec3 nA = textureGrad(uNormalDepth, atlasUV(vCellA.xy, uvA), gxA, gyA).rgb * 2.0 - 1.0;
		vec3 nB = textureGrad(uNormalDepth, atlasUV(vCellB.xy, uvB), gxB, gyB).rgb * 2.0 - 1.0;
		vec3 nC = textureGrad(uNormalDepth, atlasUV(vCellC.xy, uvC), gxC, gyC).rgb * 2.0 - 1.0;
		vec3 n = normalize(nA * aA + nB * aB + nC * aC + vec3(0.0, 1e-4, 0.0));
		vec3 nWorld = normalize(mat3(uModel) * n);
		float lambert = max(dot(nWorld, normalize(uLightDir)), 0.0);
		rgb *= 0.45 + 0.55 * lambert;
	}

	// ShaderMaterial 不走 three 的输出编码，自己转回 sRGB
	fragColor = vec4(linearToSrgb(rgb), alpha);
}
`;

const WIRE_FRAG = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0, 0.55, 0.12, 1.0); }
`;

/**
 * 线框几何：每行四条边，边端点用同一套 uv 约定（x=side，y=row*2+top）。
 * 顶点着色器与 impostor 共用，所以线的位置就是条带被裁出来的位置，不是按 uv 估的。
 * 代价是 1 像素宽（WebGL 的 gl.lineWidth 在多数平台被忽略），换来的是准。
 */
export function createWireGeometry(radius: number, rows: number): THREE.BufferGeometry {
	const position: number[] = [];
	const uv: number[] = [];
	const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
	for (let row = 0; row < rows; row++) {
		const pts = corners.map(([side, top]) => ({ side, top, uv: [side, row * 2 + top] }));
		const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
		for (const [a, b] of edges) {
			for (const k of [a, b]) {
				position.push(0, 0, 0);
				uv.push(pts[k].uv[0], pts[k].uv[1]);
			}
		}
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
	g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 1.5);
	return g;
}

export function createStripGeometry(radius: number, rows: number): THREE.BufferGeometry {
	const position: number[] = [];
	const uv: number[] = [];
	const index: number[] = [];
	for (let row = 0; row < rows; row++) {
		const first = position.length / 3;
		for (const [side, top] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
			position.push(side ? radius : -radius, -radius + (2 * radius * (row + top)) / rows, 0);
			uv.push(side, row * 2 + top);
		}
		index.push(first, first + 1, first + 2, first, first + 2, first + 3);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
	g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	g.setIndex(index);
	g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 1.5);
	return g;
}

function boundsTexture(spec: ImpostorSpec): THREE.DataTexture {
	const n = spec.packed.length;
	const data = new Float32Array(n * 4);
	for (let k = 0; k < n; k++) {
		const [left, right] = spec.packed[k];
		data[k * 4] = left & 0xffff;
		data[k * 4 + 1] = left >>> 16;
		data[k * 4 + 2] = right & 0xffff;
		data[k * 4 + 3] = right >>> 16;
	}
	const t = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.FloatType);
	t.needsUpdate = true;
	t.minFilter = t.magFilter = THREE.NearestFilter;
	return t;
}

function silhouetteTexture(spec: ImpostorSpec): THREE.DataTexture {
	const data = new Float32Array(spec.silhouette);
	const t = new THREE.DataTexture(data, spec.silhouette.length, 1, THREE.RedFormat, THREE.FloatType);
	t.needsUpdate = true;
	t.minFilter = t.magFilter = THREE.NearestFilter;
	return t;
}

export interface ImpostorHandle {
	mesh: THREE.Mesh;
	wireMesh: THREE.LineSegments;
	material: THREE.ShaderMaterial;
	setOptions(opts: RuntimeOptions): void;
	dispose(): void;
}

export function createImpostor(
	spec: ImpostorSpec,
	albedoTex: THREE.Texture,
	normalTex: THREE.Texture,
	opts: RuntimeOptions = {},
): ImpostorHandle {
	const radius = spec.radius;
	const material = new THREE.ShaderMaterial({
		glslVersion: THREE.GLSL3,
		vertexShader: IMPOSTOR_VERT,
		fragmentShader: IMPOSTOR_FRAG,
		side: THREE.DoubleSide,
		transparent: false,
		uniforms: {
			uAlbedo: { value: albedoTex },
			uNormalDepth: { value: normalTex },
			uBounds: { value: boundsTexture(spec) },
			uSil: { value: silhouetteTexture(spec) },
			uRadius: { value: radius },
			uCutout: { value: opts.cutout ?? 0.4 },
			uBlend: { value: opts.blend === false ? 0 : 1 },
			uNoCut: { value: opts.fullCard ? 1 : 0 },
			uParallaxOn: { value: (opts.parallax ?? 1) > 0 ? 1 : 0 },
			uSteps: { value: Math.min(2, Math.max(1, opts.parallax ?? 1)) },
			uLit: { value: opts.lit === false ? 0 : 1 },
			uWire: { value: opts.wire ? 1 : 0 },
			uLightDir: { value: new THREE.Vector3(0.4, 0.8, 0.5).normalize() },
			uOrtho: { value: 0 },
			uViewDirObj: { value: new THREE.Vector3(0, 0, -1) },
			// 一个 cell 宽 1/grid，留 8 倍余量：最粗的 mip 不会跨到隔壁视角
			uMaxGrad: { value: 1 / (spec.grid * 8) },
			uInvModel: { value: new THREE.Matrix4() },
			uModel: { value: new THREE.Matrix4() },
			uGrid: { value: spec.grid },
			uRows: { value: spec.rows },
		},
	});

	const mesh = new THREE.Mesh(createStripGeometry(radius, spec.rows), material);
	mesh.position.fromArray(spec.center);
	mesh.frustumCulled = false;

	const wireMaterial = new THREE.ShaderMaterial({
		glslVersion: THREE.GLSL3,
		vertexShader: IMPOSTOR_VERT,        // 同一个顶点着色器，位置就是真条带角点
		fragmentShader: WIRE_FRAG,
		uniforms: material.uniforms,        // 共享 uniform 对象，不需要同步
		transparent: true,
		depthTest: false,
		depthWrite: false,
	});
	// 必须用 LineSegments。用 Mesh 会把 64 个顶点拼成三角形，画出来是一堆乱片
	const wireMesh = new THREE.LineSegments(createWireGeometry(radius, spec.rows), wireMaterial);
	wireMesh.name = '__wire';
	wireMesh.position.fromArray(spec.center);
	wireMesh.frustumCulled = false;
	wireMesh.visible = opts.wire === true;
	wireMesh.renderOrder = 10;

	// three 的 ShaderMaterial 不注入这两个矩阵，每帧自己更新
	mesh.onBeforeRender = (_r, _s, camera) => {
		material.uniforms.uInvModel.value.copy(mesh.matrixWorld).invert();
		material.uniforms.uModel.value.copy(mesh.matrixWorld);
		const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
		material.uniforms.uOrtho.value = ortho ? 1 : 0;
		if (ortho) {
			const dir = new THREE.Vector3();
			camera.getWorldDirection(dir);
			material.uniforms.uViewDirObj.value.copy(dir).transformDirection(material.uniforms.uInvModel.value).normalize();
		}
	};

	return {
		mesh,
		wireMesh,
		material,
		setOptions(o: RuntimeOptions) {
			if (o.cutout !== undefined) material.uniforms.uCutout.value = o.cutout;
			if (o.blend !== undefined) material.uniforms.uBlend.value = o.blend ? 1 : 0;
			if (o.parallax !== undefined) {
				material.uniforms.uParallaxOn.value = o.parallax > 0 ? 1 : 0;
				material.uniforms.uSteps.value = Math.min(2, Math.max(1, o.parallax));
			}
			if (o.lit !== undefined) material.uniforms.uLit.value = o.lit ? 1 : 0;
			if (o.wire !== undefined) wireMesh.visible = o.wire;
			if (o.fullCard !== undefined) material.uniforms.uNoCut.value = o.fullCard ? 1 : 0;
		},
		dispose() {
			(material.uniforms.uBounds.value as THREE.DataTexture).dispose();
			(material.uniforms.uSil.value as THREE.DataTexture).dispose();
			material.dispose();
			mesh.geometry.dispose();
			wireMaterial.dispose();
			wireMesh.geometry.dispose();
		},
	};
}
