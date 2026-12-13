import { frameDirection } from './spec.ts';
import type { CameraProjectionState } from './preview.ts';

type Vec3 = [number, number, number];
const SVG_NS = 'http://www.w3.org/2000/svg';
const DEG = 180 / Math.PI;

/** Fixed, Y-up overview. It must not orbit with the main camera. */
function project(v: Vec3): [number, number] {
	return [160 + 88 * (0.8 * v[0] + 0.6 * v[2]), 128 - 88 * (-0.222834 * v[0] + 0.928477 * v[1] + 0.297113 * v[2])];
}
function scale(v: Vec3, s: number): Vec3 { return [v[0] * s, v[1] * s, v[2] * s]; }
function add(a: Vec3, b: Vec3): Vec3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function path(points: Vec3[], close = false): string {
	return points.map((p, i) => `${i ? 'L' : 'M'}${project(p).map(n => n.toFixed(2)).join(',')}`).join(' ') + (close ? ' Z' : '');
}
function arc(a: Vec3, b: Vec3): Vec3[] {
	return Array.from({ length: 7 }, (_, k) => {
		const v = add(scale(a, 1 - k / 6), scale(b, k / 6));
		return scale(v, 1 / (Math.hypot(...v) || 1));
	});
}
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
	const el = document.createElementNS(SVG_NS, tag);
	for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
	return el;
}
function preference(key: string): string | null {
	try { return localStorage.getItem(key); } catch { return null; }
}
function remember(key: string, value: string) {
	try { localStorage.setItem(key, value); } catch { /* A blocked preference store must not stop the preview. */ }
}

/** SVG overlay: no second WebGL context, no independent animation loop. */
export class HemisphereOverview {
	private diagram: SVGSVGElement;
	private lattice = svg('g', { class: 'projection-lattice' });
	private points = svg('g', { class: 'projection-points' });
	private activeTriangle = svg('path', { class: 'projection-triangle' });
	private labels = svg('g', { class: 'projection-active-labels' });
	private cameraRay = svg('path', { class: 'projection-ray' });
	private cameraFrustum = svg('path', { class: 'projection-frustum' });
	private cameraMarker = svg('path', { class: 'projection-camera' });
	private cameraLabel = svg('text', { class: 'projection-camera-label' });
	private effectiveMarker = svg('circle', { class: 'projection-effective', r: 4.5 });
	private projectionLink = svg('path', { class: 'projection-link' });
	private sampleNodes: SVGCircleElement[] = [];
	private state: CameraProjectionState | null = null;
	private grid = 0;
	private body: HTMLElement;
	private toggle: HTMLButtonElement;
	private enlarge: HTMLButtonElement;
	private summary: HTMLElement;
	private notice: HTMLElement;
	private azimuth: HTMLElement;
	private elevation: HTMLElement;
	private fov: HTMLElement;
	private distance: HTMLElement;
	private collapsed: boolean;
	private host: HTMLElement;
	private selectFrame: (i: number, j: number) => void;

	constructor(host: HTMLElement, selectFrame: (i: number, j: number) => void) {
		this.host = host;
		this.selectFrame = selectFrame;
		this.body = host.querySelector('#projectionBody')!;
		this.toggle = host.querySelector('#projectionCollapse')!;
		this.enlarge = host.querySelector('#projectionEnlarge')!;
		this.summary = host.querySelector('#projectionSummary')!;
		this.notice = host.querySelector('#projectionNotice')!;
		this.azimuth = host.querySelector('#projectionAzimuth')!;
		this.elevation = host.querySelector('#projectionElevation')!;
		this.fov = host.querySelector('#projectionFov')!;
		this.distance = host.querySelector('#projectionDistance')!;
		this.diagram = svg('svg', { viewBox: '0 0 320 248', role: 'group', 'aria-label': '上半球摄影机方向和烘焙采样点，点击采样点切换主预览视角' });
		this.diagram.classList.add('projection-diagram');
		host.querySelector('#projectionGraphic')!.appendChild(this.diagram);

		const rim = Array.from({ length: 65 }, (_, k) => [Math.cos(k * Math.PI / 32), 0, Math.sin(k * Math.PI / 32)] as Vec3);
		this.diagram.append(svg('path', { d: path(rim, true), class: 'projection-equator' }), this.lattice, this.activeTriangle, this.cameraRay, this.points, this.labels, this.projectionLink, this.effectiveMarker, this.cameraFrustum, this.cameraMarker, this.cameraLabel);
		this.cameraLabel.textContent = 'CAM';
		const axes = svg('g', { class: 'projection-axes', 'aria-hidden': 'true' });
		for (const [name, p] of [['+X', [1.17, 0, 0]], ['−X', [-1.17, 0, 0]], ['+Z', [0, 0, 1.17]], ['−Z', [0, 0, -1.17]], ['+Y', [0, 1.13, 0]]] as [string, Vec3][]) {
			const [x, y] = project(p);
			const text = svg('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
			text.textContent = name;
			axes.appendChild(text);
		}
		this.diagram.appendChild(axes);
		this.diagram.append(svg('circle', { cx: 160, cy: 128, r: 3, class: 'projection-origin' }));

		const stored = preference('impostor.projectionCollapsed');
		this.collapsed = stored === 'true' || (stored === null && window.innerWidth <= 900);
		this.setCollapsed(this.collapsed, false);
		this.setEnlarged(preference('impostor.projectionEnlarged') === 'true');
		this.toggle.addEventListener('click', () => this.setCollapsed(!this.collapsed));
		this.enlarge.addEventListener('click', () => this.setEnlarged(!this.host.classList.contains('large')));
		this.diagram.addEventListener('click', e => {
			// Dense grids have overlapping hit strokes. Pick the closest visible center,
			// rather than whichever SVG circle happens to be later in DOM order.
			const matrix = this.diagram.getScreenCTM();
			if (!matrix || !this.state?.available) return;
			const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
			let nearest: SVGCircleElement | null = null;
			let distance = 8;
			for (const node of this.sampleNodes) {
				const d = Math.hypot(Number(node.getAttribute('cx')) - point.x, Number(node.getAttribute('cy')) - point.y);
				if (d < distance) { distance = d; nearest = node; }
			}
			if (nearest) this.select(Number(nearest.dataset.i), Number(nearest.dataset.j));
		});
		this.diagram.addEventListener('keydown', e => {
			const target = (e.target as Element).closest<SVGCircleElement>('[data-frame]');
			if (!target || !this.state?.available) return;
			let i = Number(target.dataset.i), j = Number(target.dataset.j);
			if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.select(i, j); return; }
			if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
			e.preventDefault();
			i = Math.max(0, Math.min(this.grid - 1, i + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0)));
			j = Math.max(0, Math.min(this.grid - 1, j + (e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0)));
			this.sampleNodes.forEach(n => n.setAttribute('tabindex', '-1'));
			const next = this.sampleNodes[j * this.grid + i];
			next.setAttribute('tabindex', '0');
			next.focus();
		});
	}

	private select(i: number, j: number) {
		if (this.state?.available) this.selectFrame(i, j);
	}

	private setCollapsed(collapsed: boolean, persist = true) {
		this.collapsed = collapsed;
		this.body.hidden = collapsed;
		this.enlarge.hidden = collapsed;
		this.toggle.textContent = collapsed ? '展开' : '收起';
		this.toggle.setAttribute('aria-expanded', String(!collapsed));
		this.host.classList.toggle('collapsed', collapsed);
		if (persist) remember('impostor.projectionCollapsed', String(collapsed));
		if (!collapsed && this.state) this.update(this.state);
	}

	private setEnlarged(enlarged: boolean) {
		this.host.classList.toggle('large', enlarged);
		this.enlarge.textContent = enlarged ? '还原' : '放大';
		this.enlarge.setAttribute('aria-pressed', String(enlarged));
		remember('impostor.projectionEnlarged', String(enlarged));
	}

	private buildLattice(grid: number) {
		this.grid = grid;
		const edges: string[] = [];
		this.sampleNodes = [];
		for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
			const p = frameDirection(i, j, grid);
			for (const [di, dj] of [[1, 0], [0, 1], [1, 1]]) {
				if (i + di < grid && j + dj < grid) edges.push(path(arc(p, frameDirection(i + di, j + dj, grid))));
			}
			const [cx, cy] = project(p);
			const node = svg('circle', { cx, cy, r: grid > 8 ? 2 : 2.7, 'data-frame': `${i},${j}`, 'data-i': i, 'data-j': j, role: 'button', tabindex: '-1', 'aria-label': `采样帧 (${i},${j})，从此方向观察` });
			const title = svg('title'); title.textContent = `帧 (${i},${j}) · 点击切换观察方向`;
			node.appendChild(title);
			this.sampleNodes.push(node);
		}
		this.lattice.replaceChildren(svg('path', { d: edges.join(' ') }));
		this.points.replaceChildren(...this.sampleNodes);
		this.host.dataset.grid = String(grid);
	}

	update(state: CameraProjectionState) {
		this.state = state;
		this.host.hidden = !state.available;
		if (!state.available || this.collapsed) return;
		const { direction: d, frames } = state;
		if (frames.grid !== this.grid) this.buildLattice(frames.grid);
		const horizontal = Math.hypot(d[0], d[2]);
		const below = d[1] < -1e-5;
		const singular = below && horizontal < 1e-6;
		this.host.dataset.below = String(below);
		this.azimuth.textContent = horizontal < 1e-6 ? '—' : `${((Math.atan2(d[0], d[2]) * DEG + 360) % 360).toFixed(1)}°`;
		this.elevation.textContent = `${(Math.asin(Math.max(-1, Math.min(1, d[1]))) * DEG).toFixed(1)}°`;
		this.fov.textContent = `${state.verticalFov.toFixed(1)}°`;
		this.distance.textContent = `${state.distance.toFixed(2)} R`;
		const used = frames.cells.filter(c => c.w >= 0.02).slice().sort((a, b) => b.w - a.w);
		this.summary.textContent = `${state.mode === 'mesh' ? '网格参考' : used.length > 1 ? `${used.length} 帧混合` : '单帧'} · ${frames.grid}×${frames.grid}`;
		this.notice.textContent = singular ? '正下方无地平投影；显示实际回退帧。' : below ? '低于上半球，当前使用地平线帧。' : '点击采样点对位；视锥为方向示意。';
		this.notice.classList.toggle('warning', below);

		const activePoints = frames.cells.map(c => frameDirection(c.i, c.j, this.grid));
		this.activeTriangle.setAttribute('d', activePoints.length === 3 ? path(activePoints.flatMap((a, k) => arc(a, activePoints[(k + 1) % 3])), true) : '');
		const focusedSample = this.diagram.contains(document.activeElement);
		for (const node of this.sampleNodes) {
			const i = Number(node.dataset.i), j = Number(node.dataset.j);
			const w = frames.cells.find(c => c.i === i && c.j === j)?.w ?? 0;
			node.classList.toggle('active', w > 1e-6);
			node.setAttribute('r', String(w > 1e-6 ? 3 + 3 * w : this.grid > 8 ? 2 : 2.7));
			node.setAttribute('aria-pressed', String(w > 1e-6));
			if (!focusedSample) node.setAttribute('tabindex', i === frames.nearest.i && j === frames.nearest.j ? '0' : '-1');
		}
		this.labels.replaceChildren(...used.map((c, k) => {
			const [x, y] = project(frameDirection(c.i, c.j, this.grid));
			const label = svg('text', { x: x + 8, y: y - 8 });
			label.textContent = String.fromCharCode(65 + k);
			return label;
		}));

		// Camera radius is diagrammatic; only its direction is normalized. True distance is a separate readout.
		const camera = scale(d, 1.36);
		const [cx, cy] = project(camera);
		this.cameraMarker.setAttribute('d', `M${cx},${cy - 5} l5,5 -5,5 -5,-5 Z`);
		this.cameraLabel.setAttribute('x', String(cx > 264 ? cx - 8 : cx + 8));
		this.cameraLabel.setAttribute('y', String(Math.max(18, cy - 20)));
		this.cameraLabel.setAttribute('text-anchor', cx > 264 ? 'end' : 'start');
		this.cameraRay.setAttribute('d', path([[0, 0, 0], camera]));
		// Respect the real optical axis, roll, vertical FOV and viewport aspect, including after panning.
		const length = 0.42;
		const halfHeight = length * Math.tan(state.verticalFov / DEG / 2);
		const middle = add(camera, scale(state.forward, length));
		const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => add(add(middle, scale(state.right, x * halfHeight * state.aspect)), scale(state.up, y * halfHeight)));
		this.cameraFrustum.setAttribute('d', path(corners, true) + ' ' + corners.map(p => path([camera, p])).join(' '));
		const effective: Vec3 = below && horizontal > 1e-6 ? [d[0] / horizontal, 0, d[2] / horizontal] : d;
		const [ex, ey] = project(effective);
		this.effectiveMarker.setAttribute('cx', String(ex));
		this.effectiveMarker.setAttribute('cy', String(ey));
		this.effectiveMarker.style.display = singular ? 'none' : '';
		this.projectionLink.setAttribute('d', below && !singular ? path([d, effective]) : '');
	}
}
