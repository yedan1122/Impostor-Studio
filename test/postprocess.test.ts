import test from "node:test";
import assert from "node:assert/strict";
import {
	unPremultiply,
	dilate,
	fillDepth,
	stripBounds,
	toRGBA8,
	areaShares,
	type RawBake,
} from "../src/postprocess.ts";
import { packBounds, unpackRow } from "../src/spec.ts";

// ---------------------------------------------------------------------------------------------
// A 64x64 synthetic atlas: grid = 2, cellPx = 32, rows = 8.
// One 12x12 solid square at x = 10..21, y = 10..21 inside cell (i=0, j=1) (the top half of the
// image), every other cell empty. With y0 = (grid-1-j)*cellPx the square is in *image* rows
// 10..21, so only j = grid-1 frames may come out non-empty.
// ---------------------------------------------------------------------------------------------
const SIZE = 64;
const GRID = 2;
const CELL = 32;
const ROWS = 8;
const SQUARE = { x0: 10, x1: 21, y0: 10, y1: 21 }; // inclusive
const SQUARE_RGBA = [0.8, 0.2, 0.4, 1] as const;

function emptyRGBA(size: number): Float32Array {
	return new Float32Array(size * size * 4);
}

function put(px: Float32Array, size: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
	const i = (y * size + x) * 4;
	px[i] = r;
	px[i + 1] = g;
	px[i + 2] = b;
	px[i + 3] = a;
}

function alpha(px: Float32Array, size: number, x: number, y: number): number {
	return px[(y * size + x) * 4 + 3];
}

function makeAtlas(): RawBake {
	const albedo = emptyRGBA(SIZE);
	for (let y = SQUARE.y0; y <= SQUARE.y1; y++) {
		for (let x = SQUARE.x0; x <= SQUARE.x1; x++) put(albedo, SIZE, x, y, ...SQUARE_RGBA);
	}
	const normalDepth = emptyRGBA(SIZE);
	for (let i = 3; i < normalDepth.length; i += 4) normalDepth[i] = 0.5;
	return { size: SIZE, grid: GRID, rows: ROWS, cellPx: CELL, albedo, normalDepth };
}

const nib = (word: number, row: number): number => (word >>> (row * 4)) & 15;
const decodeLeft = (word: number, row: number): number => nib(word, row) / 32;
const decodeRight = (word: number, row: number): number => (nib(word, row) + 17) / 32;
const isEmptyRow = (lw: number, rw: number, row: number): boolean => nib(lw, row) === 15 && nib(rw, row) === 0;
const frameIsEmpty = (words: [number, number]): boolean => {
	for (let r = 0; r < ROWS; r++) if (!isEmptyRow(words[0], words[1], r)) return false;
	return true;
};

// ---------------------------------------------------------------------------------------------
// stripBounds
//
// Cross-checked during development against the shipped ground truth: feeding the reference
// alpha atlas (kvy-ref/impostor_albedo_alpha.webp, 8x8 cells of 256 px) through stripBounds
// reproduces impostorData.json's packed words exactly, 64 frames x 8 rows x 2 words, with
// stripAlpha = 0.3. The synthetic tests below pin the same behavior without a webp decoder.
// ---------------------------------------------------------------------------------------------
test("stripBounds: solid square lands only in j = grid-1 frames (no vertical flip)", () => {
	const raw = makeAtlas();
	const { packed, silhouette } = stripBounds(raw, 0.3);

	assert.equal(packed.length, GRID * GRID);
	assert.equal(silhouette.length, GRID * GRID);

	// Only 32 rows of the *image top* are drawn, so frames with j = 0 must be empty.
	for (let k = 0; k < packed.length; k++) {
		const j = Math.floor(k / GRID);
		if (j !== GRID - 1) assert.ok(frameIsEmpty(packed[k]), `frame ${k} (j=${j}) must be empty`);
	}
	const nonEmpty = packed.map((words, k) => (frameIsEmpty(words) ? -1 : k)).filter((k) => k >= 0);
	assert.deepEqual(nonEmpty, [2], "only frame (i=0, j=1) has content");

	// Mirror case: the same square in the bottom half must land in j = 0 only.
	const low = makeAtlas();
	low.albedo.fill(0);
	for (let y = SQUARE.y0 + 32; y <= SQUARE.y1 + 32; y++) {
		for (let x = SQUARE.x0; x <= SQUARE.x1; x++) put(low.albedo, SIZE, x, y, ...SQUARE_RGBA);
	}
	const lowPacked = stripBounds(low, 0.3).packed;
	const lowNonEmpty = lowPacked.map((words, k) => (frameIsEmpty(words) ? -1 : k)).filter((k) => k >= 0);
	assert.deepEqual(lowNonEmpty, [0], "bottom-half content must land in frame (i=0, j=0)");

	// Words are uint32, never negative int32.
	for (const [lw, rw] of packed) {
		for (const w of [lw, rw]) assert.ok(w >= 0 && w <= 0xffffffff && Number.isInteger(w), `word ${w} is not uint32`);
	}
});

test("stripBounds: per-row left/right nibbles, empty rows, rounding", () => {
	const raw = makeAtlas();
	const { packed } = stripBounds(raw, 0.3);
	const [lw, rw] = packed[2];

	// 12 px wide at 32 px per cell: left = floor(10/32*32) = 10, right = ceil(22/32*32)-17 = 5,
	// i.e. decoded [10/32, 22/32] = [0.3125, 0.6875].
	for (const r of [2, 3, 4, 5]) {
		assert.equal(nib(lw, r), 10, `left nibble row ${r}`);
		assert.equal(nib(rw, r), 5, `right nibble row ${r}`);
		assert.equal(decodeLeft(lw, r), 10 / 32);
		assert.equal(decodeRight(rw, r), 22 / 32);
		assert.ok(decodeLeft(lw, r) <= 0.5 && decodeRight(rw, r) >= 0.5);
		assert.ok(decodeLeft(lw, r) <= decodeRight(rw, r));
	}
	// Rows 0..1 (bottom of the cell) and 6..7 (top) miss the square: (15, 0).
	for (const r of [0, 1, 6, 7]) {
		assert.ok(isEmptyRow(lw, rw, r), `row ${r} must be the empty marker`);
		assert.equal(decodeLeft(lw, r), 15 / 32);
		assert.equal(decodeRight(rw, r), 17 / 32);
	}

	// Whole empty cells: every row is the marker, silhouette 0.
	const { silhouette } = stripBounds(raw, 0.3);
	assert.equal(silhouette[0], 0);
	assert.equal(silhouette[1], 0);
	assert.equal(silhouette[3], 0);
});

test("stripBounds: decoded strip contains every opaque pixel column", () => {
	const raw = makeAtlas();
	const { packed } = stripBounds(raw, 0.3);
	const [lw, rw] = packed[2];
	for (let r = 0; r < ROWS; r++) {
		const left = decodeLeft(lw, r);
		const right = decodeRight(rw, r);
		if (isEmptyRow(lw, rw, r)) continue;
		for (let x = SQUARE.x0; x <= SQUARE.x1; x++) {
			const u = (x + 0.5) / CELL;
			assert.ok(left <= u + 1e-12, `row ${r}: left ${left} cuts column ${x} (u=${u})`);
			assert.ok(right >= u - 1e-12, `row ${r}: right ${right} cuts column ${x} (u=${u})`);
		}
	}
});

test("stripBounds: silhouette circle radius is in frame-uv units", () => {
	const raw = makeAtlas();
	const { silhouette } = stripBounds(raw, 0.3);
	// Farthest opaque pixel center is (21, 21) -> 5.5 px from the cell center, in x and y.
	const expected = Math.hypot(5.5, 5.5) / CELL;
	assert.ok(Math.abs(silhouette[2] - expected) < 1e-9, `${silhouette[2]} != ${expected}`);
	assert.ok(silhouette[2] > 0 && silhouette[2] < 1);
});

test("stripBounds: stripAlpha is a strict threshold and never cuts alpha", () => {
	const small = 32;
	const albedo = emptyRGBA(small);
	// Float32(0.3) = 0.3000000119..., so the test threshold sits just above it.
	put(albedo, small, 5, 0, 1, 1, 1, 0.3);
	const raw: RawBake = { size: small, grid: 1, rows: 8, cellPx: 32, albedo, normalDepth: emptyRGBA(small) };
	const res = stripBounds(raw, 0.3000001);
	assert.equal(res.packed[0][0], 0xffffffff); // all 8 nibbles 15
	assert.equal(res.packed[0][1], 0); // all 8 nibbles 0
	assert.equal(res.silhouette[0], 0);
	// Just below the stored alpha, the same pixel does count.
	const res2 = stripBounds(raw, 0.2999);
	assert.notEqual(res2.packed[0][0], 0xffffffff);
	assert.notEqual(res2.silhouette[0], 0);
	// The pixel itself is untouched (continuous alpha goes into the atlas as is).
	assert.ok(Math.abs(alpha(albedo, small, 5, 0) - 0.3) < 1e-7);
});

test("stripBounds: a real (15,0) strip is rewritten to (14,0), an empty row stays (15,0)", () => {
	const small = 32;
	const albedo = emptyRGBA(small);
	// One pixel at column 15, row band 0..3 (the top strip, r = 7):
	//   left  = floor(15/32*32) = 15
	//   right = clamp(ceil(16/32*32), 17, 32) - 17 = 0  -> collides with the empty marker.
	put(albedo, small, 15, 0, 1, 1, 1, 1);
	const raw: RawBake = { size: small, grid: 1, rows: 8, cellPx: 32, albedo, normalDepth: emptyRGBA(small) };
	const { packed } = stripBounds(raw, 0.3);
	const [lw, rw] = packed[0];
	assert.equal(nib(lw, 7), 14, "conflict fix must widen the left edge to 14/32");
	assert.equal(nib(rw, 7), 0);
	assert.ok(!isEmptyRow(lw, rw, 7), "(14,0) is a real strip, not the empty marker");
	assert.equal(decodeLeft(lw, 7), 14 / 32);
	assert.equal(decodeRight(rw, 7), 17 / 32);
	assert.ok(decodeLeft(lw, 7) <= 15.5 / 32 && decodeRight(rw, 7) >= 15.5 / 32);

	// A genuinely empty row in the same frame is still (15, 0).
	for (let r = 0; r < 7; r++) assert.ok(isEmptyRow(lw, rw, r));
});

test("stripBounds: a narrow strip left of centre keeps its 15 left nibble when it is not (15,0)", () => {
	const small = 32;
	const albedo = emptyRGBA(small);
	put(albedo, small, 15, 0, 1, 1, 1, 1);
	put(albedo, small, 20, 0, 1, 1, 1, 1);
	const raw: RawBake = { size: small, grid: 1, rows: 8, cellPx: 32, albedo, normalDepth: emptyRGBA(small) };
	const [lw, rw] = stripBounds(raw, 0.3).packed[0];
	assert.equal(nib(lw, 7), 15);
	assert.equal(nib(rw, 7), 4); // ceil(21/32*32) = 21 -> 21-17
	assert.ok(!isEmptyRow(lw, rw, 7));
	assert.equal(decodeLeft(lw, 7), 15 / 32);
	assert.equal(decodeRight(rw, 7), 21 / 32);
});

test("stripBounds: left/right are the extremes over the whole band, not of its first pixel row", () => {
	const small = 32;
	const albedo = emptyRGBA(small);
	// Top strip (image rows 0..3, r = 7): row 0 is x 20..25, row 1 is x 5..10.
	// The band's left edge comes from row 1 (5), the right edge from row 0 (25).
	for (let x = 20; x <= 25; x++) put(albedo, small, x, 0, 1, 1, 1, 1);
	for (let x = 5; x <= 10; x++) put(albedo, small, x, 1, 1, 1, 1, 1);
	const raw: RawBake = { size: small, grid: 1, rows: 8, cellPx: 32, albedo, normalDepth: emptyRGBA(small) };
	const [lw, rw] = stripBounds(raw, 0.3).packed[0];
	assert.equal(nib(lw, 7), 5, "left must be the minimum column over the band");
	assert.equal(nib(rw, 7), 9, "right must be ceil((max column + 1) * 32 / cellPx) - 17");
	for (let r = 0; r < 7; r++) assert.ok(isEmptyRow(lw, rw, r));
});

test("stripBounds: packed words round-trip through spec.ts packBounds / unpackRow", () => {
	const raw = makeAtlas();
	const { packed } = stripBounds(raw, 0.3);
	const words = packed[2];

	// The square's true bounds are whole pixel edges here: [10/32, 22/32].
	const left = new Float32Array(ROWS);
	const right = new Float32Array(ROWS);
	for (let r = 0; r < ROWS; r++) {
		if (r >= 2 && r <= 5) {
			left[r] = 10 / 32;
			right[r] = 22 / 32;
		} else {
			left[r] = 1; // l >= r -> empty row
			right[r] = 0;
		}
	}
	assert.deepEqual(packBounds(left, right, ROWS), words);

	for (const r of [2, 3, 4, 5]) {
		assert.deepEqual(unpackRow(words, r), { left: 10 / 32, right: 22 / 32, empty: false });
	}
	for (const r of [0, 1, 6, 7]) {
		assert.deepEqual(unpackRow(words, r), { left: 15 / 32, right: 17 / 32, empty: true });
	}
});

// ---------------------------------------------------------------------------------------------
// areaShares
// ---------------------------------------------------------------------------------------------
test("areaShares: opaque and strip fractions of the whole card area", () => {
	const raw = makeAtlas();
	const { packed } = stripBounds(raw, 0.3);
	const shares = areaShares(raw, packed, 0.3);

	const opaquePixels = (SQUARE.x1 - SQUARE.x0 + 1) * (SQUARE.y1 - SQUARE.y0 + 1);
	assert.ok(Math.abs(shares.opaque - opaquePixels / (SIZE * SIZE)) < 1e-12, `opaque ${shares.opaque}`);

	// 4 non-empty rows of width 12/32, per frame -> 4 * (12/32) / 8; mean over 4 frames.
	const perFrame = (4 * (22 - 10) / 32) / ROWS;
	assert.ok(Math.abs(shares.strips - perFrame / 4) < 1e-12, `strips ${shares.strips}`);
	assert.ok(shares.opaque > 0 && shares.opaque < 1);
	assert.ok(shares.strips > shares.opaque);
});

// ---------------------------------------------------------------------------------------------
// unPremultiply
// ---------------------------------------------------------------------------------------------
test("unPremultiply: divides RGB by alpha, leaves alpha alone, no NaN", () => {
	const px = Float32Array.from([
		0.5, 0.25, 0.1, 0.5, // -> 1, 0.5, 0.2
		0.001, 0.002, 0.003, 0.002, // alpha below the 0.004 guard -> RGB zeroed
		0.0, 0.0, 0.0, 0.0,
		0.1, 0.1, 0.1, 1.0, // -> unchanged
	]);
	const a0 = Array.from(px).filter((_, i) => i % 4 === 3);
	unPremultiply(px);

	assert.ok(Math.abs(px[0] - 1) < 1e-6);
	assert.ok(Math.abs(px[1] - 0.5) < 1e-6);
	assert.ok(Math.abs(px[2] - 0.2) < 1e-6);
	assert.deepEqual([px[4], px[5], px[6]], [0, 0, 0]);
	for (let i = 3; i < px.length; i += 4) assert.equal(px[i], a0[(i - 3) / 4], "alpha must not change");
	for (const v of px) assert.ok(Number.isFinite(v), "un-premultiply produced NaN/Infinity");
});

// ---------------------------------------------------------------------------------------------
// dilate
// ---------------------------------------------------------------------------------------------
type Seed = { x: number; y: number; color: readonly number[] };

function nearestByBruteForce(x: number, y: number, seeds: Seed[]): { d: number; candidates: Seed[] } {
	let d = Infinity;
	for (const s of seeds) d = Math.min(d, Math.hypot(s.x - x, s.y - y));
	return { d, candidates: seeds.filter((s) => Math.hypot(s.x - x, s.y - y) <= d + 1e-12) };
}

function seedAtlas(seeds: Seed[]): Float32Array {
	const px = emptyRGBA(SIZE);
	for (let i = 0; i < px.length; i += 4) {
		px[i] = 0;
		px[i + 1] = 0;
		px[i + 2] = 0;
		px[i + 3] = 0;
	}
	for (const s of seeds) put(px, SIZE, s.x, s.y, s.color[0], s.color[1], s.color[2], s.color[3]);
	return px;
}

const SEEDS: Seed[] = [
	{ x: 5, y: 7, color: [1, 0.25, 0, 1] },
	{ x: 50, y: 40, color: [0, 0.5, 1, 1] },
];

test("dilate: every empty pixel gets the nearest solid pixel's color, alpha untouched", () => {
	const px = seedAtlas(SEEDS);
	const beforeAlpha = new Float32Array(SIZE * SIZE);
	for (let p = 0; p < SIZE * SIZE; p++) beforeAlpha[p] = px[p * 4 + 3];

	dilate(px, SIZE, SIZE, 3);

	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const { candidates } = nearestByBruteForce(x, y, SEEDS);
			const got = [px[(y * SIZE + x) * 4], px[(y * SIZE + x) * 4 + 1], px[(y * SIZE + x) * 4 + 2]];
			const matches = candidates.some((s) => s.color[0] === got[0] && s.color[1] === got[1] && s.color[2] === got[2]);
			assert.ok(matches, `(${x},${y}) got ${got} but the nearest seed color is not among ${JSON.stringify(candidates.map((c) => c.color))}`);
			assert.equal(px[(y * SIZE + x) * 4 + 3], beforeAlpha[y * SIZE + x], `alpha moved at (${x},${y})`);
		}
	}
	// No black rim: seed colors are not black, so no filled pixel may be black.
	for (let p = 0; p < SIZE * SIZE; p++) {
		if (beforeAlpha[p] > 0) continue;
		const rgb = px[p * 4] + px[p * 4 + 1] + px[p * 4 + 2];
		assert.ok(rgb > 0.5, `empty pixel ${p} stayed black after dilate`);
	}
});

test("dilate: respects radiusPx, untouched pixels keep their value", () => {
	const px = seedAtlas(SEEDS);
	for (let p = 0; p < SIZE * SIZE; p++) {
		if (px[p * 4 + 3] > 0) continue;
		px[p * 4] = 0.25;
		px[p * 4 + 1] = 0.25;
		px[p * 4 + 2] = 0.25;
	}
	const radius = 4;
	const before = Float32Array.from(px);
	dilate(px, SIZE, radius, 3);

	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const { d, candidates } = nearestByBruteForce(x, y, SEEDS);
			const p = (y * SIZE + x) * 4;
			if (d > radius + 1e-12) {
				for (let c = 0; c < 3; c++) assert.equal(px[p + c], before[p + c], `(${x},${y}) outside radius was modified`);
			} else {
				const matches = candidates.some((s) => s.color[0] === px[p] && s.color[1] === px[p + 1] && s.color[2] === px[p + 2]);
				assert.ok(matches, `(${x},${y}) inside radius was not filled from the nearest seed`);
			}
		}
	}
});

test("dilate: channels = 4 also fills alpha", () => {
	const px = seedAtlas(SEEDS);
	dilate(px, SIZE, 4, 4);
	assert.equal(alpha(px, SIZE, 5, 7), 1, "seed alpha unchanged");
	assert.equal(alpha(px, SIZE, 5, 6), 1, "adjacent pixel gets seed alpha");
	assert.equal(alpha(px, SIZE, 0, 0), 0, "far pixel keeps its (clear) alpha");
	const got = [px[(6 * SIZE + 5) * 4], px[(6 * SIZE + 5) * 4 + 1], px[(6 * SIZE + 5) * 4 + 2]];
	assert.deepEqual(got, [1, 0.25, 0]);
});

// ---------------------------------------------------------------------------------------------
// fillDepth
// ---------------------------------------------------------------------------------------------
function depthAtlas(): { nd: Float32Array; mask: Float32Array } {
	const nd = new Float32Array(SIZE * SIZE * 4);
	for (let p = 0; p < SIZE * SIZE; p++) {
		nd[p * 4] = 0.6;
		nd[p * 4 + 1] = 0.7;
		nd[p * 4 + 2] = 1.0;
		nd[p * 4 + 3] = 0;
	}
	const mask = new Float32Array(SIZE * SIZE);
	const depths: Array<[number, number, number]> = [
		[5, 7, 0.25],
		[50, 40, 0.75],
	];
	for (const [x, y, d] of depths) {
		nd[(y * SIZE + x) * 4 + 3] = d;
		mask[y * SIZE + x] = 1;
	}
	return { nd, mask };
}

test("fillDepth: empty pixels take the nearest solid pixel's depth, no zeros left", () => {
	const { nd, mask } = depthAtlas();
	const rgbBefore = new Float32Array(nd.length);
	for (let p = 0; p < SIZE * SIZE; p++) for (let c = 0; c < 3; c++) rgbBefore[p * 4 + c] = nd[p * 4 + c];

	fillDepth(nd, SIZE, SIZE, mask);

	const seeds = [
		{ x: 5, y: 7, color: [0.25], alpha: 1 },
		{ x: 50, y: 40, color: [0.75], alpha: 1 },
	];
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const { candidates } = nearestByBruteForce(x, y, seeds);
			const depth = nd[(y * SIZE + x) * 4 + 3];
			assert.ok(depth > 0, `depth at (${x},${y}) is still 0`);
			assert.ok(depth >= 0 && depth <= 1, `depth at (${x},${y}) out of range: ${depth}`);
			assert.ok(candidates.some((s) => s.color[0] === depth), `depth at (${x},${y}) is not the nearest solid depth: ${depth}`);
			for (let c = 0; c < 3; c++) {
				assert.equal(nd[(y * SIZE + x) * 4 + c], rgbBefore[(y * SIZE + x) * 4 + c], `normal channel moved at (${x},${y})`);
			}
		}
	}
});

test("fillDepth: respects radiusPx and accepts interleaved RGBA alpha", () => {
	const radius = 4;
	const { nd, mask } = depthAtlas();
	fillDepth(nd, SIZE, radius, mask);
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const { d } = nearestByBruteForce(x, y, [
				{ x: 5, y: 7, color: [0] },
				{ x: 50, y: 40, color: [0] },
			]);
			const depth = nd[(y * SIZE + x) * 4 + 3];
			if (d > radius + 1e-12) assert.equal(depth, 0, `(${x},${y}) outside radius must stay clear`);
			else assert.ok(depth > 0, `(${x},${y}) inside radius was not filled`);
		}
	}

	// Same call with the albedo-style interleaved buffer must agree.
	const A = depthAtlas();
	const interleaved = new Float32Array(SIZE * SIZE * 4);
	for (let p = 0; p < SIZE * SIZE; p++) interleaved[p * 4 + 3] = A.mask[p];
	fillDepth(A.nd, SIZE, radius, interleaved);
	const B = depthAtlas();
	fillDepth(B.nd, SIZE, radius, B.mask);
	assert.deepEqual(Array.from(A.nd), Array.from(B.nd));
});

// ---------------------------------------------------------------------------------------------
// toRGBA8
// ---------------------------------------------------------------------------------------------
test("toRGBA8: exact sRGB for albedo RGB, linear for alpha and normalDepth", () => {
	assert.equal(Array.from(toRGBA8(Float32Array.from([0, 0, 0, 0]), true)).join(), "0,0,0,0");
	assert.equal(Array.from(toRGBA8(Float32Array.from([0, 0, 0, 0]), false)).join(), "0,0,0,0");

	const linear = toRGBA8(Float32Array.from([0.5, 0.5, 0.5, 1]), false);
	assert.ok(Math.abs(linear[0] - 128) <= 1, `0.5 linear -> ${linear[0]}`);
	assert.equal(linear[3], 255);

	const srgb = toRGBA8(Float32Array.from([0.5, 0.5, 0.5, 1]), true);
	assert.ok(Math.abs(srgb[0] - 188) <= 1, `0.5 sRGB -> ${srgb[0]}`);
	// Exact transfer (not pow(x, 1/2.2)): 0.18 -> ~118.
	const mid = toRGBA8(Float32Array.from([0.18, 0.18, 0.18, 1]), true);
	assert.ok(Math.abs(mid[0] - Math.round((1.055 * Math.pow(0.18, 1 / 2.4) - 0.055) * 255)) <= 0);

	// Alpha is never gamma-encoded: 0.5 -> 128 either way.
	assert.equal(toRGBA8(Float32Array.from([0, 0, 0, 0.5]), true)[3], 128);
	assert.equal(toRGBA8(Float32Array.from([0, 0, 0, 0.5]), false)[3], 128);

	// Clamping and size.
	const clamp = toRGBA8(Float32Array.from([-1, 2, 0.9999, 1.5]), true);
	assert.deepEqual(Array.from(clamp), [0, 255, 255, 255]);
	const px = new Float32Array(SIZE * SIZE * 4);
	const out = toRGBA8(px, true);
	assert.equal(out.length, px.length);
	assert.ok(out instanceof Uint8Array);
});


test('fillDepth 不跨 cell 借深度', () => {
	const size = 8;
	const grid = 2;
	const nd = new Float32Array(size * size * 4);
	const alpha = new Float32Array(size * size * 4);
	// 左格 (3,4) 放一个实心像素，深度 0.8；右格 (4,4) 是空的
	const put = (x: number, y: number, a: number, depth: number) => {
		const p = (y * size + x) * 4;
		alpha[p + 3] = a;
		nd[p + 3] = depth;
	};
	put(3, 4, 1, 0.8);
	put(4, 4, 0, 1);
	fillDepth(nd, size, 4, alpha, grid);
	const right = nd[(4 * size + 4) * 4 + 3];
	if (right === 0.8) throw new Error('右格借到了左格的深度');
});

test('dilate 不跨 cell 借颜色', () => {
	const size = 8;
	const grid = 2;
	const px = new Float32Array(size * size * 4);
	const p = (3 * size + 3) * 4;
	px[p] = 0.9; px[p + 1] = 0.1; px[p + 2] = 0.2; px[p + 3] = 1;
	const q = (4 * size + 3) * 4;
	px[q + 3] = 0;
	dilate(px, size, 4, 3, grid);
	if (Math.abs(px[q] - 0.9) < 1e-6) throw new Error('右格借到了左格的颜色');
});


test('补齐：邻格种子更近时，本格目标仍拿到本格种子（计划 7.2 反例）', () => {
	const size = 64, grid = 2;
	const rgba = new Float32Array(size * size * 4);
	const nd = new Float32Array(size * size * 4);
	for (let i = 0; i < size * size; i++) nd[i * 4 + 3] = 1; // 初始无效深度
	const put = (x: number, y: number, rgb: [number, number, number], depth: number) => {
		const p = (y * size + x) * 4;
		rgba[p] = rgb[0]; rgba[p + 1] = rgb[1]; rgba[p + 2] = rgb[2]; rgba[p + 3] = 1;
		nd[p + 3] = depth;
	};
	put(27, 20, [0.2, 0.4, 0.8], 0.4);
	const target = (20 * size + 31) * 4;   // 行 y=20，列 x=31
	const read = () => [rgba[target], rgba[target + 1], rgba[target + 2], nd[target + 3]];

	dilate(rgba, size, 8, 3, grid);
	fillDepth(nd, size, 8, rgba, grid);
	const withoutNeighbour = read();

	// 加一个更近的邻格种子（距离 1），旧实现会让本格目标拿不到本格种子
	put(32, 20, [1, 0, 0], 0.9);
	dilate(rgba, size, 8, 3, grid);
	fillDepth(nd, size, 8, rgba, grid);
	const withNeighbour = read();

	if (Math.abs(withoutNeighbour[0] - 0.2) > 1e-6) throw new Error(`本格补齐失败：${withoutNeighbour}`);
	if (withNeighbour.join(',') !== withoutNeighbour.join(',')) throw new Error(`邻格种子影响了本格：${withoutNeighbour} → ${withNeighbour}`);
});
