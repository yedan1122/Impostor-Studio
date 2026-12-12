// ImpostorSpec 数据契约。见 docs/06-spec.md。
//
// 这一层是纯函数、零依赖（不 import three），所以能直接丢进 node --test。
// 烘焙端用 packBounds 把条带边界打成两个 uint32，运行时用 unpackRow 解回来。
// frameDirection 与 encodeDirection 必须成对：改一个必须改另一个，见 docs/13-verify.md。

export interface ImpostorSpec {
	version: number;
	grid: number;
	rows: number;
	radius: number;
	center: [number, number, number];
	packed: Array<[number, number]>;
	silhouette: number[];
	atlas: { cellPx: number; albedo: string; normalDepth: string };
	parallaxSteps: number;
	/** 资产默认运行配置：进引擎后按这份配置建材质，不读界面当前值。 */
	runtime?: { blend: boolean; cutout: number; parallaxSteps: 0 | 1 | 2; mips: boolean };
	source: { format: string; unitScale: number; unitScaleMode: string };
}

/** 契约版本。只增不减：加字段不升版本，改字段语义才升。 */
const SPEC_VERSION = 1;
/** 每行 4 bit，两个 uint32 一共 8 行；rows 超过 8 就没地方放。 */
const MAX_ROWS = 8;
/** 精度 1/32：16 个 nibble 劈成左半（左边界）与右半（右边界）。 */
const Q = 32;
/** 右边界解码偏移：真实值 = (nibble + 17) / 32，落在 [0.531, 1]。 */
const RIGHT_BIAS = 17;
/** 空行标记 (15, 0)。解码成 (15/32, 17/32)，是一条跨中线的空条带。 */
const EMPTY_LEFT = 15;
const EMPTY_RIGHT = 0;
/** 解码值，避免在每个调用点重算。 */
const EMPTY_LEFT_VALUE = EMPTY_LEFT / Q; // 0.46875
const EMPTY_RIGHT_VALUE = (EMPTY_RIGHT + RIGHT_BIAS) / Q; // 0.53125

/**
 * frame (i, j) 的相机方向：从 capture sphere 球心指向相机，单位向量，y-up。
 *
 * i 是列、j 是从图像底部往上数的行，都从 0 起。四个角分别落在
 * -x / -z / +z / +x 上（grid 的 j=0 是底部那排）。
 *
 * 这是 hemi-octahedral 编码的正向；反向是 encodeDirection，也是 shader 里的那段。
 */
export function frameDirection(i: number, j: number, grid: number): [number, number, number] {
	const g1 = grid - 1;
	// grid <= 1 时没有 lattice 可言，退化成「正上方」，至少保证是单位向量。
	if (!(g1 > 0)) return [0, 1, 0];

	const ex = (i / g1) * 2 - 1;
	const ey = (j / g1) * 2 - 1;
	// 菱形 -> 方形：|px| + |py| <= 1。
	const px = (ex + ey) / 2;
	const py = (ex - ey) / 2;

	const x = px;
	const y = 1 - Math.abs(px) - Math.abs(py); // 八面体上单位向量剩的那个分量，恒 >= 0
	const z = -py; // 图像行往上增，y-up 右手系里 -z 为前

	const len = Math.hypot(x, y, z);
	if (!(len > 0) || !Number.isFinite(len)) return [0, 1, 0];
	return [x / len, y / len, z / len];
}

/**
 * frameDirection 的反函数，也是 shader 里的编码：
 *
 *   vec3 b = vec3(d.x, -d.z, max(d.y, 0.0));
 *   vec2 p = b.xy / (abs(b.x) + abs(b.y) + b.z);
 *   vec2 grid = (vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5) * float(grid - 1);
 *
 * 返回值是连续坐标，正常情况下是落在 lattice 上的整数（i, j）；调用方自己 round。
 * 地平线以下的方向被钳到地平线（只烤了上半球）。不收具体 grid 之外的值。
 */
export function encodeDirection(d: [number, number, number], grid: number): [number, number] {
	const g1 = grid - 1;
	if (!(g1 > 0)) return [0, 0];

	const bx = d[0];
	const by = -d[2];
	const bz = Math.max(d[1], 0); // 下半球折到地平线
	const s = Math.abs(bx) + Math.abs(by) + bz;
	// 正下方（或零向量）：没有地平投影可谈，指向 lattice 中心。
	if (!(s > 1e-12)) return [g1 / 2, g1 / 2];

	const px = bx / s;
	const py = by / s;
	return [((px + py) * 0.5 + 0.5) * g1, ((px - py) * 0.5 + 0.5) * g1];
}

/**
 * 把一个 frame 的 rows 行边界（0..1，每帧每行）打成两个 uint32。
 *
 * 取整规则（docs/08-postprocess.md 6.4）：左边界向下取整、右边界向上取整，
 * 条带只会宽不会窄。真实窄条带算出的 (15, 0) 会撞上空行标记，此时把左 nibble
 * 退到 14——仍然只宽不窄（14/32 < 15/32）。
 *
 * 空行的表示：left[r] / right[r] 非有限，或者 left[r] >= right[r]（这一行没有列
 * 超过 stripAlpha）。不要用 (0, 0) 以外的假值来糊弄——(0, 0) 会当成空行，
 * 是因为任何真实条带都要跨过中线，left < right 恒成立。
 */
export function packBounds(left: Float32Array, right: Float32Array, rows: number): [number, number] {
	if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
		throw new RangeError(`packBounds: rows 必须是 1..${MAX_ROWS} 的整数，收到 ${rows}`);
	}
	if (left.length < rows || right.length < rows) {
		throw new RangeError(
			`packBounds: left/right 至少要有 ${rows} 个元素，收到 ${left.length}/${right.length}`,
		);
	}

	let wl = 0;
	let wr = 0;
	for (let r = 0; r < rows; r++) {
		const l = left[r];
		const rt = right[r];

		let ql: number;
		let qr: number;
		if (!(Number.isFinite(l) && Number.isFinite(rt)) || l >= rt) {
			// 空行。
			ql = EMPTY_LEFT;
			qr = EMPTY_RIGHT;
		} else {
			ql = Math.floor(l * Q);
			if (ql < 0) ql = 0;
			else if (ql > 15) ql = 15;

			// 右边界向上取整：store = clamp(ceil(right*32), 17, 32) - 17，落在 0..15。
			qr = Math.ceil(rt * Q);
			if (qr < RIGHT_BIAS) qr = RIGHT_BIAS;
			else if (qr > Q) qr = Q;
			qr -= RIGHT_BIAS;

			// 真实窄条带被算成 (15, 0)，和空行标记撞车；左边界退一格。
			if (ql === EMPTY_LEFT && qr === EMPTY_RIGHT) ql = EMPTY_LEFT - 1;
		}

		const shift = r * 4;
		// 必须 >>> 0：bit 31 会落到 int32 的负半区，uint32 才是契约。
		wl = (wl | (ql << shift)) >>> 0;
		wr = (wr | (qr << shift)) >>> 0;
	}
	return [wl, wr];
}

/**
 * 解出某个 frame 的第 row 行边界（0..1）。
 *
 * 位运算一律 >>>：packed 是 uint32（如 2843189228 > 2^31），用 `>>` 或 `|0`
 * 会变负数。空行返回 (15/32, 17/32) 与 empty: true。
 */
export function unpackRow(
	words: [number, number],
	row: number,
): { left: number; right: number; empty: boolean } {
	if (!Number.isInteger(row) || row < 0 || row > MAX_ROWS - 1) {
		throw new RangeError(`unpackRow: row 必须是 0..${MAX_ROWS - 1} 的整数，收到 ${row}`);
	}
	const shift = row * 4;
	const ql = (words[0] >>> shift) & 15;
	const qr = (words[1] >>> shift) & 15;

	if (ql === EMPTY_LEFT && qr === EMPTY_RIGHT) {
		return { left: EMPTY_LEFT_VALUE, right: EMPTY_RIGHT_VALUE, empty: true };
	}
	return { left: ql / Q, right: (qr + RIGHT_BIAS) / Q, empty: false };
}

/**
 * 每个 frame 摊成 4 个 float32：`[leftLo, leftHi, rightLo, rightHi]`。
 *
 * uniformArray 是 float32，只能精确表示 2^24 以内的整数，32 位字直接传会丢低位。
 * shader 侧拼回：`word = lo + hi * 65536`。
 */
export function toHalves(packed: Array<[number, number]>): number[] {
	const out = new Array<number>(packed.length * 4);
	for (let k = 0; k < packed.length; k++) {
		const pair = packed[k];
		// >>> 0：允许调用方塞进来 int32 形态的值，这里统一按 uint32 拆。
		const l = pair[0] >>> 0;
		const r = pair[1] >>> 0;
		out[k * 4 + 0] = l & 0xffff;
		out[k * 4 + 1] = l >>> 16;
		out[k * 4 + 2] = r & 0xffff;
		out[k * 4 + 3] = r >>> 16;
	}
	return out;
}

/**
 * 运行时加载前的契约检查。坏输入直接抛，不做尽力而为的解析：
 * 错一个 nibble 整个模型就崩形。
 *
 * 只做结构与范围检查，不重算 packed。未知字段允许存在（加字段不升版本）。
 */
export function validateSpec(x: unknown): ImpostorSpec {
	const root = requireObject(x, '(root)');
	const version = root.version;

	if (typeof version !== 'number' || !Number.isInteger(version)) {
		fail('version', `必须是整数，收到 ${describe(version)}`);
	}
	if (version !== SPEC_VERSION) {
		fail(
			'version',
			version > SPEC_VERSION
				? `运行时读不懂更高的契约版本 ${version}（只认 ${SPEC_VERSION}）`
				: `契约版本必须是 ${SPEC_VERSION}，收到 ${version}`,
		);
	}

	const grid = root.grid;
	if (typeof grid !== 'number' || !Number.isInteger(grid) || grid < 2 || grid > 64) {
		fail('grid', `必须是 2..64 的整数，收到 ${describe(grid)}`);
	}

	const rows = root.rows;
	if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
		fail('rows', `必须是 1..${MAX_ROWS} 的整数（每行 4 bit，两个 uint32 只放得下 8 行），收到 ${describe(rows)}`);
	}

	const radius = root.radius;
	if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
		fail('radius', `必须是有限正数，收到 ${describe(radius)}`);
	}

	const center = root.center;
	if (!Array.isArray(center) || center.length !== 3) {
		fail('center', '必须是长度为 3 的数组');
	}
	for (let a = 0; a < 3; a++) {
		const v: unknown = center[a];
		if (typeof v !== 'number' || !Number.isFinite(v)) {
			fail(`center[${a}]`, `必须是有限数字，收到 ${describe(v)}`);
		}
	}

	const frames = grid * grid;

	const packed = root.packed;
	if (!Array.isArray(packed) || packed.length !== frames) {
		fail('packed', `长度必须是 grid²=${frames}，收到 ${describe(packed)}`);
	}
	for (let k = 0; k < frames; k++) {
		const pair: unknown = packed[k];
		if (!Array.isArray(pair) || pair.length !== 2) {
			fail(`packed[${k}]`, '必须是 [leftWord, rightWord] 两元素数组');
		}
		for (let s = 0; s < 2; s++) {
			const v: unknown = pair[s];
			if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 0xffffffff) {
				fail(`packed[${k}][${s}]`, `必须是 uint32 整数（0..4294967295），收到 ${describe(v)}`);
			}
		}
	}

	const silhouette = root.silhouette;
	if (!Array.isArray(silhouette) || silhouette.length !== frames) {
		fail('silhouette', `长度必须是 grid²=${frames}，收到 ${describe(silhouette)}`);
	}
	for (let k = 0; k < frames; k++) {
		const v: unknown = silhouette[k];
		// frame uv 单位的外接圆半径，cell 内最大 sqrt(0.5²+0.5²)≈0.707；上限给 2 是留余量。
		if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 2) {
			fail(`silhouette[${k}]`, `必须是 0..2 的有限数字，收到 ${describe(v)}`);
		}
	}

	const atlas = requireObject(root.atlas, 'atlas');
	const cellPx = atlas.cellPx;
	if (typeof cellPx !== 'number' || !Number.isInteger(cellPx) || cellPx < 1 || cellPx > 8192) {
		fail('atlas.cellPx', `必须是 1..8192 的整数，收到 ${describe(cellPx)}`);
	}
	requireString(atlas.albedo, 'atlas.albedo');
	requireString(atlas.normalDepth, 'atlas.normalDepth');

	const parallaxSteps = root.parallaxSteps;
	if (
		typeof parallaxSteps !== 'number' ||
		!Number.isInteger(parallaxSteps) ||
		parallaxSteps < 0 ||
		parallaxSteps > 2
	) {
		fail('parallaxSteps', `必须是 0..2 的整数，收到 ${describe(parallaxSteps)}`);
	}

	const source = requireObject(root.source, 'source');
	requireString(source.format, 'source.format');
	const unitScale = source.unitScale;
	if (typeof unitScale !== 'number' || !Number.isFinite(unitScale) || unitScale <= 0) {
		fail('source.unitScale', `必须是有限正数，收到 ${describe(unitScale)}`);
	}
	requireString(source.unitScaleMode, 'source.unitScaleMode');

	return root as unknown as ImpostorSpec;
}

// —— validateSpec 的小工具 ——

function fail(path: string, message: string): never {
	throw new TypeError(`ImpostorSpec.${path}: ${message}`);
}

function describe(v: unknown): string {
	if (typeof v === 'string') return JSON.stringify(v);
	if (typeof v === 'number') return String(v);
	if (Array.isArray(v)) return `Array(${v.length})`;
	if (v === null) return 'null';
	if (typeof v === 'object') return 'object';
	return String(v);
}

function requireObject(v: unknown, path: string): Record<string, unknown> {
	if (typeof v !== 'object' || v === null || Array.isArray(v)) {
		fail(path, `必须是对象，收到 ${describe(v)}`);
	}
	return v as Record<string, unknown>;
}

function requireString(v: unknown, path: string): string {
	if (typeof v !== 'string' || v.length === 0) {
		fail(path, `必须是非空字符串，收到 ${describe(v)}`);
	}
	return v;
}
