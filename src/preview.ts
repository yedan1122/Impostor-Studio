// 预览：一个真场景，能看见 impostor 本体，四种模式对照。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createImpostor, type ImpostorHandle } from './runtime.ts';
import { frameDirection, type ImpostorSpec } from './spec.ts';

export type PreviewMode = 'mesh' | 'strips' | 'blend' | 'parallax';

export interface ActiveFrames {
	cells: Array<{ i: number; j: number; w: number }>;
	nearest: { i: number; j: number };
	grid: number;
}

/** 相机投影的只读快照。方向为世界空间，距离以当前资产的包围球半径为单位。 */
export interface CameraProjectionState {
	available: boolean;
	/** 模型中心指向相机，不能用相机光轴替代；平移观察目标后两者不再共线。 */
	direction: [number, number, number];
	/** 相机的真实正交基：forward 指向屏幕内，right / up 对应画面右方和上方。 */
	forward: [number, number, number];
	right: [number, number, number];
	up: [number, number, number];
	distance: number;
	/** 考虑 camera.zoom 后的有效垂直视场角，单位为度。 */
	verticalFov: number;
	aspect: number;
	frames: ActiveFrames;
	mode: PreviewMode;
}

/** RGBA8 缓冲（左上角原点）转纹理：DataTexture 的 v=0 在底部，所以要翻一次行。 */
export function toTexture(rgba: Uint8Array, size: number, srgb: boolean, opts: { mips?: boolean; aniso?: number } = {}): THREE.DataTexture {
	const flipped = new Uint8Array(rgba.length);
	const stride = size * 4;
	for (let y = 0; y < size; y++) {
		flipped.set(rgba.subarray((size - 1 - y) * stride, (size - y) * stride), y * stride);
	}
	const t = new THREE.DataTexture(flipped, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
	t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
	t.magFilter = THREE.LinearFilter;
	// 旋转时的边缘噪点主要是缩小采样没 mipmap。albedo 开 mip 加各向异性，深度图不开（会把深度糊掉）
	t.minFilter = opts.mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
	t.generateMipmaps = opts.mips === true;
	if (opts.mips) t.anisotropy = opts.aniso ?? 4;
	t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
	t.needsUpdate = true;
	return t;
}

export class Preview {
	private renderer: THREE.WebGLRenderer;
	private scene = new THREE.Scene();
	private camera: THREE.PerspectiveCamera;
	private controls: OrbitControls;
	private source: THREE.Object3D | null = null;
	private impostor: ImpostorHandle | null = null;
	private textures: THREE.Texture[] = [];
	private albedoTex: THREE.DataTexture | null = null;
	private hasLoaded = false;
	private blendOn = true;
	private ground: { group: THREE.Object3D; axes: THREE.LineSegments | null } | null = null;
	private raf = 0;
	private mode: PreviewMode = 'parallax';
	private wire = false;
	private ghost = false;
	private ghostMat = new THREE.MeshBasicMaterial({ color: 0x4ad6b0, transparent: true, opacity: 0.16, depthWrite: false });
	private ghostSwaps: Array<{ mesh: THREE.Mesh; original: THREE.Material | THREE.Material[] }> = [];
	private ro: ResizeObserver | null = null;
	private grid = 8;
	private centerV = new THREE.Vector3();
	private radius = 1;
	private dist = 1;
	/** 相机换了视角就回调当前用到的那几帧，HUD 靠它实时更新 */
	onFrames: ((f: ActiveFrames) => void) | null = null;
	private lastKey = '';
	/** 独立于帧权重：平移、缩放、画幅变化和网格模式也会更新投影缩略图。 */
	onProjection: ((state: CameraProjectionState) => void) | null = null;
	private lastProjectionKey = '';

	constructor(container: HTMLElement) {
		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
		// updateStyle 必须是 true。写 false 时 canvas 的 CSS 尺寸会退化到绘制缓冲的像素尺寸，
		// dpr 2 的屏幕上就是两倍大，被容器 overflow 裁掉，只剩左上角一块能看
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(container.clientWidth || 640, container.clientHeight || 480, true);
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.setClearAlpha(0);
		container.appendChild(this.renderer.domElement);
		this.camera = new THREE.PerspectiveCamera(38, container.clientWidth / container.clientHeight, 0.01, 1000);
		this.controls = new OrbitControls(this.camera, this.renderer.domElement);
		this.controls.enableDamping = true;

		const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x2a2118, 1.6);
		const dir = new THREE.DirectionalLight(0xfff2d8, 2.2);
		dir.position.set(3, 6, 4);
		this.scene.add(hemi, dir);

		this.resize(container);
		this.ro = new ResizeObserver(() => this.resize(container));
		this.ro.observe(container);
		this.loop();
	}

	private resize(container: HTMLElement) {
		const w = container.clientWidth || 640;
		const h = container.clientHeight || 480;
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(w, h, true);
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
	}

	load(source: THREE.Object3D, spec: ImpostorSpec, albedoRgba: Uint8Array, normalRgba: Uint8Array, size: number, opts: { keepCamera?: boolean } = {}) {
		this.clear();
		this.source = source;
		this.scene.add(source);
		this.collectGhost();
		this.ghost = false;

		const albedoTex = toTexture(albedoRgba, size, true, { mips: true, aniso: 8 });
		const normalTex = toTexture(normalRgba, size, false);
		this.textures.push(albedoTex, normalTex);
		this.albedoTex = albedoTex;

		this.impostor = createImpostor(spec, albedoTex, normalTex, { lit: true, wire: this.wire, blend: this.blendOn });
		this.scene.add(this.impostor.mesh);
		this.scene.add(this.impostor.wireMesh);

		const c = new THREE.Vector3().fromArray(spec.center);
		const r = spec.radius;
		// 世界网格替代圆盘：跟随相机透视，被模型正确遮挡，远处淡出
		const grid = this.buildGrid(r, c.y - r);
		grid.name = '__grid';
		this.scene.add(grid);
		this.ground = { group: grid, axes: grid.getObjectByName('__axes') as THREE.LineSegments | null };

		this.grid = spec.grid;
		this.centerV.copy(c);
		this.radius = r;
		this.dist = r * 2.6;
		this.lastKey = '';
		this.lastProjectionKey = '';
		// 同一模型重烤：保留相机与观察中心，才能在同一角度比较改前改后
		if (!opts.keepCamera || !this.hasLoaded) {
			this.controls.target.copy(c).setY(c.y - r * 0.1);
			this.camera.position.copy(c).add(new THREE.Vector3(r * 2.1, r * 1.15, r * 2.1));
			this.camera.updateProjectionMatrix();
		}
		this.hasLoaded = true;
		this.applyMode();
	}

	/** 线框开关：在 shader 里画条带边界，不是后加的线，跟着裁切走。 */
	setWire(on: boolean) {
		this.wire = on;
		this.impostor?.setOptions({ wire: on });
	}

	/**
	 * 世界网格：主线 + 次线，顶点色随距离淡到背景，避免边缘出现摩尔纹。
	 * 轴线单独一层，方便单独关掉。
	 */
	private buildGrid(radius: number, y: number): THREE.Object3D {
		const span = radius * 6;
		const step = radius * 0.5;
		const group = new THREE.Group();
		group.position.y = y;

		const minor: number[] = [];
		const minorColors: number[] = [];
		const major: number[] = [];
		const majorColors: number[] = [];
		const bg = new THREE.Color(0x0e1116);

		for (let i = -span; i <= span + 1e-6; i += step) {
			const isMajor = Math.abs(i) < 1e-6 || Math.abs(Math.abs(i) - Math.round(Math.abs(i))) < 1e-6;
			const target = isMajor ? major : minor;
			const colors = isMajor ? majorColors : minorColors;
			const alpha = isMajor ? 0.55 : 0.28;
			const base = new THREE.Color(isMajor ? 0x39434f : 0x242c36);
			for (const [a, b] of [[[-span, i], [span, i]], [[i, -span], [i, span]]] as const) {
				for (const [x, z] of [a, b]) {
					target.push(x, 0, z);
					const t = Math.min(1, Math.abs(x) / span + Math.abs(z) / span);
					const c = base.clone().lerp(bg, Math.min(1, t * 1.1));
					colors.push(c.r, c.g, c.b, alpha * (1 - t * 0.85));
				}
			}
		}

		const make = (pos: number[], col: number[], opacity: number) => {
			const g = new THREE.BufferGeometry();
			g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
			g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
			const m = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false });
			return new THREE.LineSegments(g, m);
		};
		group.add(make(minor, minorColors, 0.8));
		group.add(make(major, majorColors, 1));

		const axisGeo = new THREE.BufferGeometry();
		axisGeo.setAttribute('position', new THREE.Float32BufferAttribute([
			-span, 0.001, 0, span, 0.001, 0,
			0, 0.001, -span, 0, 0.001, span,
		], 3));
		const axis = new THREE.LineSegments(axisGeo, new THREE.LineBasicMaterial({ color: 0xf0a24a, transparent: true, opacity: 0.25, depthWrite: false }));
		axis.name = '__axes';
		group.add(axis);
		return group;
	}

	/** 网格与轴线开关，纯辅助层，不进烘焙与导出。 */
	setGrid(on: boolean) {
		if (!this.ground) return;
		this.ground.group.visible = on;
	}

	/** 诊断：albedo 用不用 mipmap。关掉可分离"缩小采样串格"与几何问题。 */
	setMips(on: boolean) {
		if (!this.albedoTex) return;
		this.albedoTex.minFilter = on ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
		this.albedoTex.needsUpdate = true;
	}

	/** 诊断：整张卡片 vs 裁切条带，用来分离几何覆盖问题。 */
	setFullCard(on: boolean) {
		this.impostor?.setOptions({ fullCard: on });
	}

	/** 源模型幽灵：半透明叠在原位，用来看 impostor 与网格对不对得上。 */
	setGhost(on: boolean) {
		this.ghost = on;
		this.applyGhost();
	}

	private applyGhost() {
		if (!this.source) return;
		if (this.ghost) {
			for (const s of this.ghostSwaps) s.mesh.material = this.ghostMat;
			this.source.visible = true;
		} else {
			// 只恢复材质，不清映射：关掉再开还得能半透明，映射留到下次 load 重建
			for (const s of this.ghostSwaps) s.mesh.material = s.original;
			this.applyMode();
		}
	}

	private collectGhost() {
		this.ghostSwaps = [];
		this.source?.traverse(o => {
			const mesh = o as THREE.Mesh;
			if (!mesh.isMesh) return;
			this.ghostSwaps.push({ mesh, original: mesh.material });
		});
	}

	/** 立刻渲染一帧并回读：drawImage 依赖 preserveDrawingBuffer，读之前先画一次最稳。 */
	sampleAt(u: number, v: number): number[] {
		this.renderer.render(this.scene, this.camera);
		const c = this.renderer.domElement;
		const tmp = document.createElement('canvas');
		tmp.width = c.width;
		tmp.height = c.height;
		const ctx = tmp.getContext('2d')!;
		ctx.drawImage(c, 0, 0);
		const d = ctx.getImageData(Math.round(u * c.width), Math.round(v * c.height), 1, 1).data;
		return [d[0], d[1], d[2], d[3]];
	}

	/** 只改材质参数，不重烤。 */
	setRuntime(opts: { blend?: boolean; parallax?: 0 | 1 | 2; cutout?: number; lit?: boolean }) {
		if (opts.blend !== undefined) this.blendOn = opts.blend;
		this.impostor?.setOptions(opts);
	}

	setMode(mode: PreviewMode) {
		this.mode = mode;
		// 网格模式只改变可见性，继续保留运行参数，供半球图解释模拟采样。
		if (mode !== 'mesh') {
			this.blendOn = mode === 'blend' || mode === 'parallax';
			this.impostor?.setOptions({
				blend: this.blendOn,
				parallax: mode === 'parallax' ? 1 : 0,
				lit: true,
			});
		}
		this.applyMode();
	}

	private applyMode() {
		if (!this.source || !this.impostor) return;
		this.source.visible = this.mode === 'mesh' || this.ghost;
		this.impostor.mesh.visible = this.mode !== 'mesh';
		this.impostor.wireMesh.visible = this.mode !== 'mesh' && this.wire;
	}

	private loop = () => {
		this.raf = requestAnimationFrame(this.loop);
		this.controls.update();
		this.renderer.render(this.scene, this.camera);
		if (!this.onFrames && !this.onProjection) return;
		const state = this.projectionState();
		const f = state.frames;
		// A/B/C 两处均按可见权重排序；跨过阈值或交换排名时，即使两位小数没变也须刷新。
		const order = f.cells.filter(c => c.w >= 0.02).slice().sort((a, b) => b.w - a.w).map(c => `${c.i},${c.j}`).join('|');
		const frameKey = `${f.grid}:${f.nearest.i},${f.nearest.j}:${order}:${f.cells.map(c => `${c.i},${c.j},${c.w.toFixed(2)}`).join('|')}`;
		if (this.impostor && this.onFrames && frameKey !== this.lastKey) {
			this.lastKey = frameKey;
			this.onFrames(f);
		}
		if (this.onProjection) {
			// 精度远低于一个缩略图像素；静止时不反复写 DOM，阻尼中的相机继续平滑更新。
			const pose = [
				...state.direction, ...state.forward, ...state.right, ...state.up,
				state.distance, state.verticalFov, state.aspect,
				...this.camera.position.toArray(),
			].map(v => v.toFixed(6)).join(',');
			const key = `${state.available}:${state.mode}:${this.blendOn}:${frameKey}:${pose}`;
			if (key !== this.lastProjectionKey) {
				this.lastProjectionKey = key;
				this.onProjection(state);
			}
		}
	};

	/** 只采集状态，不改变主相机、不重烤；无资产时 available=false。 */
	projectionState(): CameraProjectionState {
		this.camera.updateWorldMatrix(true, false);
		const world = this.camera.matrixWorld;
		const position = new THREE.Vector3().setFromMatrixPosition(world);
		const offset = position.sub(this.impostor ? this.impostor.mesh.position : this.centerV);
		const distance = offset.length();
		const direction = distance > 1e-12 ? offset.divideScalar(distance) : new THREE.Vector3(0, 1, 0);
		const tuple = (v: THREE.Vector3): [number, number, number] => [v.x, v.y, v.z];
		return {
			available: this.impostor !== null && this.source !== null,
			direction: tuple(direction),
			forward: tuple(new THREE.Vector3().setFromMatrixColumn(world, 2).normalize().negate()),
			right: tuple(new THREE.Vector3().setFromMatrixColumn(world, 0).normalize()),
			up: tuple(new THREE.Vector3().setFromMatrixColumn(world, 1).normalize()),
			distance: distance / this.radius,
			verticalFov: this.camera.getEffectiveFOV(),
			aspect: this.camera.aspect,
			frames: this.activeFrames(),
			mode: this.mode,
		};
	}

	/** 当前视角落在哪几帧上。与顶点着色器的编码同一套数学，改一处必须改两处。 */
	activeFrames(): ActiveFrames {
		const g1 = this.grid - 1;
		const d = this.camera.position.clone().sub(this.impostor ? this.impostor.mesh.position : this.centerV);
		// 相机方向转到 impostor 对象空间（impostor 只有平移，没有旋转）
		d.normalize();
		const b = new THREE.Vector3(d.x, -d.z, Math.max(d.y, 0));
		// 与 runtime.ts 的 GLSL 分母一致，包括接近正下方的退化方向。
		const s = Math.max(Math.abs(b.x) + Math.abs(b.y) + b.z, 1e-6);
		const px = b.x / s;
		const py = b.y / s;
		const gx = ((px + py) * 0.5 + 0.5) * g1;
		const gy = ((px - py) * 0.5 + 0.5) * g1;
		const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
		const bx = clamp(Math.floor(gx), 0, g1 - 1);
		const by = clamp(Math.floor(gy), 0, g1 - 1);
		const tx = clamp(gx - bx, 0, 1);
		const ty = clamp(gy - by, 0, 1);
		// 关闭混合时着色器只取最近帧，这里也必须只报一帧，否则面板显示三帧而实际是一帧
		if (!this.blendOn) {
			const ni0 = clamp(Math.round(gx), 0, g1);
			const nj0 = clamp(Math.round(gy), 0, g1);
			return { cells: [{ i: ni0, j: nj0, w: 1 }], nearest: { i: ni0, j: nj0 }, grid: this.grid };
		}
		const cells = [
			{ i: bx, j: by, w: 1 - Math.max(tx, ty) },
			{ i: bx + (tx > ty ? 1 : 0), j: by + (tx > ty ? 0 : 1), w: Math.abs(tx - ty) },
			{ i: bx + 1, j: by + 1, w: Math.min(tx, ty) },
		];
		const ni = clamp(Math.round(gx), 0, g1);
		const nj = clamp(Math.round(gy), 0, g1);
		return { cells, nearest: { i: ni, j: nj }, grid: this.grid };
	}

	/** 把相机放到某个帧的方向上，用来点 HUD 里的格子对位。 */
	lookFrom(i: number, j: number) {
		const dir = frameDirection(i, j, this.grid);
		const v = new THREE.Vector3(dir[0], dir[1], dir[2]);
		this.camera.position.copy(this.centerV).addScaledVector(v, this.dist);
		this.camera.up.set(0, 1, 0);
		this.camera.lookAt(this.centerV);
		this.controls.target.copy(this.centerV);
		this.controls.update();
	}

	private clear() {
		if (this.source) this.scene.remove(this.source);
		if (this.impostor) { this.scene.remove(this.impostor.mesh); this.scene.remove(this.impostor.wireMesh); this.impostor.dispose(); }
		for (const t of this.textures) t.dispose();
		this.textures = [];
		const grid = this.scene.getObjectByName('__grid');
		if (grid) this.scene.remove(grid);
		this.ground = null;
		this.source = null;
		this.impostor = null;
		this.lastKey = '';
		this.lastProjectionKey = '';
	}

	dispose() {
		cancelAnimationFrame(this.raf);
		this.ro?.disconnect();
		this.clear();
		this.ghostMat.dispose();
		this.controls.dispose();
		this.renderer.dispose();
		this.onFrames = null;
		this.onProjection = null;
	}
}
