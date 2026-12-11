// CPU postprocess for the baked impostor atlas. Pure functions, no three, no DOM.
//
// Pipeline order (docs/08-postprocess.md) — do not reorder:
//   readback -> unPremultiply -> dilate(color) -> fillDepth -> stripBounds -> toRGBA8
//
// Layout: cell (i, j) occupies x0 = i*cellPx, y0 = (grid-1-j)*cellPx, top-left origin.
// Strip row r counts from the bottom of the cell (runtime uv.y = row*2+top, ys = (row+top)/8,
// so r = 0 is the bottom strip). In image space its band is (rows-1-r).

export interface RawBake {
	size: number;
	grid: number;
	rows: number;
	cellPx: number;
	albedo: Float32Array; // RGBA, linear light, length size*size*4
	normalDepth: Float32Array; // RGB normal 0..1, A depth (Z-R)/2R
}

// Alpha at or below this is treated as empty. Same cutoff as the un-premultiply
// guard: below it the RGB is not trustworthy (it was zeroed, or never written).
const ALPHA_EPS = 0.004;

/**
 * 逐格求最近实心像素。
 * 先把整张图找最近再拒绝跨格是不完整的：隔壁种子更近时，本格本来可用的种子会被漏掉，
 * 目标像素拿不到补齐（计划 7.2 的 CPU 反例）。这里按 cell 单独跑一次距离变换。
 */
function nearestPerCell(alphaAt: (pixel: number) => number, size: number, grid: number): { sx: Int32Array; sy: Int32Array } {
	if (!grid || grid < 2) return jumpFlood(alphaAt, size);
	const n = size * size;
	const sx = new Int32Array(n).fill(-1);
	const sy = new Int32Array(n).fill(-1);
	const cell = Math.floor(size / grid);
	for (let cy = 0; cy < grid; cy++) {
		for (let cx = 0; cx < grid; cx++) {
			const x0 = cx * cell;
			const y0 = cy * cell;
			const local = (l: number) => alphaAt((y0 + Math.floor(l / cell)) * size + (x0 + (l % cell)));
			const { sx: lsx, sy: lsy } = jumpFlood(local, cell);
			for (let ly = 0; ly < cell; ly++) {
				for (let lx = 0; lx < cell; lx++) {
					const li = ly * cell + lx;
					if (lsx[li] < 0) continue;
					const ai = (y0 + ly) * size + (x0 + lx);
					sx[ai] = x0 + lsx[li];
					sy[ai] = y0 + lsy[li];
				}
			}
		}
	}
	return { sx, sy };
}



// The atlas stores 8 rows of 4-bit bounds per frame (two uint32 words).
const MAX_PACKED_ROWS = 8;

/** Convert premultiplied RGBA back to straight alpha. Alpha itself is not modified. */
export function unPremultiply(px: Float32Array): void {
	for (let i = 0; i + 3 < px.length; i += 4) {
		const a = px[i + 3] < 0 ? 0 : px[i + 3] > 1 ? 1 : px[i + 3];
		if (a > ALPHA_EPS) {
			px[i] /= a;
			px[i + 1] /= a;
			px[i + 2] /= a;
		} else {
			px[i] = 0;
			px[i + 1] = 0;
			px[i + 2] = 0;
		}
	}
}

/**
 * Jump-flood distance transform over the alpha channel.
 * Returns, for every pixel, the coordinate of the nearest solid pixel (alpha > ALPHA_EPS),
 * or (-1, -1) when the image has no solid pixel at all.
 */
function jumpFlood(alphaAt: (pixel: number) => number, size: number): { sx: Int32Array; sy: Int32Array } {
	const n = size * size;
	const sx = new Int32Array(n).fill(-1);
	const sy = new Int32Array(n).fill(-1);

	for (let y = 0; y < size; y++) {
		const row = y * size;
		for (let x = 0; x < size; x++) {
			if (alphaAt(row + x) > ALPHA_EPS) {
				sx[row + x] = x;
				sy[row + x] = y;
			}
		}
	}

	let any = false;
	for (let p = 0; p < n; p++) {
		if (sx[p] >= 0) {
			any = true;
			break;
		}
	}
	if (!any) return { sx, sy };

	// Highest power of two below size, then halve down to 1, plus unit passes to settle ties.
	let top = 1;
	while (top * 2 < size) top *= 2;
	const steps: number[] = [];
	for (let s = top; s >= 1; s >>= 1) steps.push(s);
	steps.push(1, 1);

	for (let si = 0; si < steps.length; si++) {
		const step = steps[si];
		const reverse = (si & 1) === 1;
		const yStart = reverse ? size - 1 : 0;
		const yEnd = reverse ? -1 : size;
		const yInc = reverse ? -1 : 1;
		const xStart = reverse ? size - 1 : 0;
		const xEnd = reverse ? -1 : size;
		const xInc = reverse ? -1 : 1;

		for (let y = yStart; y !== yEnd; y += yInc) {
			const row = y * size;
			for (let x = xStart; x !== xEnd; x += xInc) {
				const p = row + x;
				let bestX = sx[p];
				let bestY = sy[p];
				let bestD = bestX < 0 ? Infinity : (bestX - x) * (bestX - x) + (bestY - y) * (bestY - y);

				for (let dy = -1; dy <= 1; dy++) {
					const ny = y + dy * step;
					if (ny < 0 || ny >= size) continue;
					const nrow = ny * size;
					for (let dx = -1; dx <= 1; dx++) {
						if (dx === 0 && dy === 0) continue;
						const nx = x + dx * step;
						if (nx < 0 || nx >= size) continue;
						const q = nrow + nx;
						const cx = sx[q];
						if (cx < 0) continue;
						const cy = sy[q];
						const d = (cx - x) * (cx - x) + (cy - y) * (cy - y);
						if (d < bestD) {
							bestD = d;
							bestX = cx;
							bestY = cy;
						}
					}
				}
				sx[p] = bestX;
				sy[p] = bestY;
			}
		}
	}
	return { sx, sy };
}

/**
 * Extend the first `channels` channels of every empty pixel from the nearest solid pixel,
 * up to `radiusPx` away (Euclidean). With channels = 3 alpha is never touched.
 */
export function dilate(px: Float32Array, size: number, radiusPx: number, channels: 3 | 4, grid = 0): void {
	if (!(radiusPx > 0) || size <= 0) return;
	const n = size * size;
	const { sx, sy } = nearestPerCell((p) => px[p * 4 + 3], size, grid);
	const r2 = radiusPx * radiusPx;
	for (let p = 0; p < n; p++) {
		if (px[p * 4 + 3] > ALPHA_EPS) continue; // solid stays
		const cx = sx[p];
		if (cx < 0) continue;
		const cy = sy[p];
		const x = p % size;
		const y = (p - x) / size;
		const d2 = (cx - x) * (cx - x) + (cy - y) * (cy - y);
		if (d2 > r2) continue;
		const dst = p * 4;
		const src = cy * size + cx;
		px[dst] = px[src * 4];
		px[dst + 1] = px[src * 4 + 1];
		px[dst + 2] = px[src * 4 + 2];
		if (channels === 4) px[dst + 3] = px[src * 4 + 3];
	}
}

/**
 * Replace the depth (A) of empty pixels with the depth of the nearest solid pixel,
 * up to `radiusPx` away. Normal channels are left alone; empty pixels keep their A
 * only where no solid pixel is in range.
 *
 * `solidAlpha` is either the interleaved RGBA albedo (length size*size*4, A read at i*4+3)
 * or a per-pixel alpha mask (length size*size).
 */
export function fillDepth(nd: Float32Array, size: number, radiusPx: number, solidAlpha: Float32Array, grid = 0): void {
	if (size <= 0) return;
	const perPixel = solidAlpha.length === size * size;
	const alphaAt = perPixel
		? (p: number) => solidAlpha[p]
		: (p: number) => solidAlpha[p * 4 + 3];
	const { sx, sy } = nearestPerCell(alphaAt, size, grid);
	const n = size * size;
	const r2 = radiusPx * radiusPx;
	for (let p = 0; p < n; p++) {
		if (alphaAt(p) > ALPHA_EPS) continue; // solid keeps its own depth
		const cx = sx[p];
		if (cx < 0) continue;
		const cy = sy[p];
		const x = p % size;
		const y = (p - x) / size;
		const d2 = (cx - x) * (cx - x) + (cy - y) * (cy - y);
		if (d2 > r2) continue;
		nd[p * 4 + 3] = nd[(cy * size + cx) * 4 + 3];
	}
}

/**
 * Per frame, per strip row: left/right bounds (4 bits each, docs/06-spec.md) and the
 * silhouette circle radius in frame-uv units.
 *
 * Solid means alpha > stripAlpha. stripAlpha only decides the bounds; it never cuts pixels.
 */
export function stripBounds(
	raw: RawBake,
	stripAlpha: number,
): { packed: Array<[number, number]>; silhouette: number[] } {
	const { size, grid, rows, cellPx, albedo } = raw;
	const frames = grid * grid;
	const packed: Array<[number, number]> = new Array(frames);
	const silhouette: number[] = new Array(frames);
	const packRows = Math.min(rows, MAX_PACKED_ROWS);

	for (let j = 0; j < grid; j++) {
		for (let i = 0; i < grid; i++) {
			const x0 = i * cellPx;
			const y0 = (grid - 1 - j) * cellPx;
			let leftWord = 0;
			let rightWord = 0;
			let maxD2 = 0;

			for (let r = 0; r < rows; r++) {
				// r counts up from the bottom of the cell; image rows count down.
				const band = rows - 1 - r;
				const ly0 = Math.floor((band * cellPx) / rows);
				const ly1 = Math.floor(((band + 1) * cellPx) / rows);
				let first = -1;
				let last = -1;

				for (let ly = ly0; ly < ly1; ly++) {
					const y = y0 + ly;
					if (y < 0 || y >= size) continue;
					const rowBase = y * size;
					for (let lx = 0; lx < cellPx; lx++) {
						const x = x0 + lx;
						if (x >= size) break;
						const a = albedo[(rowBase + x) * 4 + 3];
						if (!(a > stripAlpha)) continue;
						if (first < 0 || lx < first) first = lx;
						if (lx > last) last = lx;
						const du = (lx + 0.5) / cellPx - 0.5;
						const dv = (ly + 0.5) / cellPx - 0.5;
						const d2 = du * du + dv * dv;
						if (d2 > maxD2) maxD2 = d2;
					}
				}

				if (r < packRows) {
					let ql: number;
					let qr: number;
					if (first < 0) {
						ql = 15;
						qr = 0; // empty-row marker
					} else {
						// Left floors, right ceils: the strip is never narrower than the silhouette.
						ql = Math.floor((first / cellPx) * 32);
						ql = ql < 0 ? 0 : ql > 15 ? 15 : ql;
						let hi = Math.ceil(((last + 1) / cellPx) * 32);
						hi = hi < 17 ? 17 : hi > 32 ? 32 : hi;
						qr = hi - 17;
						// A real narrow strip may collide with the marker; store it as (14, 0).
						if (ql === 15 && qr === 0) ql = 14;
					}
					leftWord = (leftWord | (ql << (r * 4))) >>> 0;
					rightWord = (rightWord | (qr << (r * 4))) >>> 0;
				}
			}

			const k = j * grid + i;
			packed[k] = [leftWord, rightWord];
			silhouette[k] = Math.sqrt(maxD2);
		}
	}

	return { packed, silhouette };
}

function srgbTransfer(x: number): number {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function toByte(x: number): number {
	if (!(x > 0)) return 0;
	if (x >= 1) return 255;
	const v = Math.round(x * 255);
	return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * Float RGBA -> 8-bit RGBA. When `srgbEncode` is true the exact sRGB transfer is applied
 * to RGB only (albedo); alpha and the normal/depth atlas stay linear. The buffer is
 * assumed straight-alpha: transparent pixels keep their RGB (lossless "exact" needs it).
 */
export function toRGBA8(src: Float32Array, srgbEncode: boolean): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i + 3 < src.length; i += 4) {
		out[i] = toByte(srgbEncode ? srgbTransfer(src[i]) : src[i]);
		out[i + 1] = toByte(srgbEncode ? srgbTransfer(src[i + 1]) : src[i + 1]);
		out[i + 2] = toByte(srgbEncode ? srgbTransfer(src[i + 2]) : src[i + 2]);
		out[i + 3] = toByte(src[i + 3]);
	}
	return out;
}

const nibble = (word: number, row: number): number => (word >>> (row * 4)) & 15;

/**
 * Fractions of the total card area, both over the whole atlas:
 *  - opaque: pixels with alpha > stripAlpha
 *  - strips: area covered by the decoded per-row strips (empty rows contribute nothing)
 */
export function areaShares(
	raw: RawBake,
	packed: Array<[number, number]>,
	stripAlpha: number,
): { opaque: number; strips: number } {
	const { grid, rows, albedo } = raw;
	const pixels = Math.floor(albedo.length / 4);

	let opaqueCount = 0;
	for (let i = 0; i < pixels; i++) {
		if (albedo[i * 4 + 3] > stripAlpha) opaqueCount++;
	}
	const opaque = pixels > 0 ? opaqueCount / pixels : 0;

	const frames = grid * grid;
	const packRows = Math.min(rows, MAX_PACKED_ROWS);
	let summed = 0;
	for (let k = 0; k < frames; k++) {
		const words = packed[k];
		if (!words) continue;
		const lw = words[0] >>> 0;
		const rw = words[1] >>> 0;
		for (let r = 0; r < packRows; r++) {
			const ql = nibble(lw, r);
			const qr = nibble(rw, r);
			if (ql === 15 && qr === 0) continue; // empty row: no strip
			const left = ql / 32;
			const right = (qr + 17) / 32;
			if (right > left) summed += (right - left) / rows;
		}
	}
	const strips = frames > 0 ? summed / frames : 0;

	return { opaque, strips };
}
