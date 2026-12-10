// src/spec.ts 的单元测试（docs/13-verify.md 第一层）。
//
// 跑法：node --test test/spec.test.ts   （Node 24+ 原生剥类型，不装任何东西）

import test from 'node:test';
import assert from 'node:assert/strict';

import {
	frameDirection,
	encodeDirection,
	packBounds,
	unpackRow,
	toHalves,
	validateSpec,
} from '../src/spec.ts';

const GRIDS = [4, 8, 16];
/** docs/13-verify.md：往返误差 < 1e-4。 */
const ROUND_TRIP_TOL = 1e-4;
/** 1/32 量化的抄近路值，别在每个断言里重算。 */
const EMPTY_LEFT = 15 / 32;
const EMPTY_RIGHT = 17 / 32;

function near(actual: readonly number[], expected: readonly number[], tol = 1e-6, what = ''): void {
	assert.equal(actual.length, expected.length, `${what}: 长度不一致`);
	for (let a = 0; a < expected.length; a++) {
		assert.ok(
			Math.abs(actual[a] - expected[a]) <= tol,
			`${what}: 第 ${a} 个分量 ${actual[a]} 与期望 ${expected[a]} 差超过 ${tol}`,
		);
	}
}

/** 确定性随机，测试失败能一模一样复现。 */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** 造一份形状正确、数值来自 packBounds 的 spec。 */
function makeSpec(grid = 8, rows = 8, overrides: Record<string, unknown> = {}): any {
	const frames = grid * grid;
	const packed: Array<[number, number]> = [];
	const silhouette: number[] = [];
	for (let k = 0; k < frames; k++) {
		const left = new Float32Array(rows);
		const right = new Float32Array(rows);
		for (let r = 0; r < rows; r++) {
			left[r] = 0.3 + 0.02 * ((k + r) % 7);
			right[r] = 0.62 + 0.01 * ((k * 3 + r) % 9);
		}
		packed.push(packBounds(left, right, rows));
		silhouette.push(0.5039);
	}
	return {
		version: 1,
		grid,
		rows,
		radius: 3.721,
		center: [-0.039, 3.39, 0.064],
		packed,
		silhouette,
		atlas: { cellPx: 256, albedo: 'albedo_alpha.webp', normalDepth: 'normal_depth.webp' },
		parallaxSteps: 1,
		source: { format: 'glb', unitScale: 0.1352, unitScaleMode: 'auto' },
		...overrides,
	};
}

// —— frameDirection / encodeDirection ——

test('frameDirection: 单位向量、上半球、四角锚定', () => {
	for (const grid of GRIDS) {
		for (let j = 0; j < grid; j++) {
			for (let i = 0; i < grid; i++) {
				const d = frameDirection(i, j, grid);
				assert.equal(d.length, 3);
				const len = Math.hypot(d[0], d[1], d[2]);
				assert.ok(Math.abs(len - 1) <= 1e-9, `grid=${grid} (${i},${j}) 不是单位向量：|d|=${len}`);
				assert.ok(d[1] >= -1e-9, `grid=${grid} (${i},${j}) 落到下半球：y=${d[1]}`);
			}
		}
	}

	// grid = 8 的四个角：左下 -x、右下 -z、左上 +z、右上 +x（y-up，-z 为前）。
	near(frameDirection(0, 0, 8), [-1, 0, 0], 1e-9, 'grid8 左下');
	near(frameDirection(7, 0, 8), [0, 0, -1], 1e-9, 'grid8 右下');
	near(frameDirection(0, 7, 8), [0, 0, 1], 1e-9, 'grid8 左上');
	near(frameDirection(7, 7, 8), [1, 0, 0], 1e-9, 'grid8 右上');
	// lattice 正中（grid = 9 的 (4,4)）是正上方。
	near(frameDirection(4, 4, 9), [0, 1, 0], 1e-9, 'grid9 中心');
	// grid <= 1 不崩。
	near(frameDirection(0, 0, 1), [0, 1, 0], 1e-9, 'grid1 退化');
});

test('frameDirection / encodeDirection 往返：grid 4/8/16 全枚举，误差 < 1e-4', () => {
	for (const grid of GRIDS) {
		let maxErr = 0;
		for (let j = 0; j < grid; j++) {
			for (let i = 0; i < grid; i++) {
				const d = frameDirection(i, j, grid);
				const [gi, gj] = encodeDirection(d, grid);

				assert.ok(Number.isFinite(gi) && Number.isFinite(gj), `grid=${grid} (${i},${j}) 编码出非有限值`);
				assert.ok(Math.abs(gi - i) <= ROUND_TRIP_TOL, `grid=${grid} (${i},${j}) 列回不来：${gi}`);
				assert.ok(Math.abs(gj - j) <= ROUND_TRIP_TOL, `grid=${grid} (${i},${j}) 行回不来：${gj}`);
				// 正常情况下就是 lattice 上的整数，不是「差不多」。
				assert.ok(Math.abs(gi - Math.round(gi)) <= 1e-9);
				assert.ok(Math.abs(gj - Math.round(gj)) <= 1e-9);
				assert.equal(Math.round(gi), i);
				assert.equal(Math.round(gj), j);

				maxErr = Math.max(maxErr, Math.abs(gi - i), Math.abs(gj - j));
			}
		}
		assert.ok(maxErr < ROUND_TRIP_TOL, `grid=${grid} 最大往返误差 ${maxErr} ≥ ${ROUND_TRIP_TOL}`);
	}
});

test('encodeDirection: 地平线以下钳到地平线，退化方向落在 lattice 中心', () => {
	// y < 0 的分量被丢掉，等价于它在地平线上的投影。
	const below: [number, number, number] = [0.3, -0.5, 0.2];
	near(encodeDirection(below, 8), encodeDirection([0.3, 0, 0.2], 8), 1e-12, '地平线钳制');

	// 正下方 / 零向量没有地平线投影，退化成中心，不吐 NaN。
	near(encodeDirection([0, -1, 0], 8), [3.5, 3.5], 1e-12, '正下方');
	near(encodeDirection([0, 0, 0], 4), [1.5, 1.5], 1e-12, '零向量');
	near(encodeDirection([0, 1, 0], 8), [3.5, 3.5], 1e-12, '正上方');

	// grid <= 1 不崩。
	near(encodeDirection([0, -1, 0], 1), [0, 0], 1e-12, 'grid1 退化');
});

// —— packBounds / unpackRow ——

test('packBounds: 条带取整例子（cell 256，首列 10，末列 201）→ (1/32, 26/32)', () => {
	const cellPx = 256;
	const firstCol = 10;
	const lastCol = 201;

	const left = new Float32Array(8).fill(firstCol / cellPx); // 0.0390625
	const right = new Float32Array(8).fill((lastCol + 1) / cellPx); // 202/256
	const words = packBounds(left, right, 8);

	// 左 q = floor(10/256*32) = 1；右存值 = ceil(202/256*32) - 17 = 26 - 17 = 9。
	assert.equal((words[0] >>> 0) & 15, 1, '第 0 行左 nibble');
	assert.equal((words[1] >>> 0) & 15, 9, '第 0 行右 nibble');
	// 8 行全是同一个值：0x11111111 / 0x99999999。
	assert.equal(words[0] >>> 0, 0x11111111);
	assert.equal(words[1] >>> 0, 0x99999999);
	assert.ok(words[0] > 0 && words[1] > 0, 'packed 必须是 uint32，不能是 int32 负数');

	for (let r = 0; r < 8; r++) {
		const row = unpackRow(words, r);
		assert.equal(row.empty, false, `第 ${r} 行不该是空行`);
		assert.equal(row.left, 1 / 32, `第 ${r} 行左边界`);
		assert.equal(row.right, 26 / 32, `第 ${r} 行右边界`);
		assert.ok(row.left <= firstCol / cellPx, '左边界必须只宽不窄');
		assert.ok(row.right >= (lastCol + 1) / cellPx, '右边界必须只宽不窄');
	}

	// 只写一行时结果一样（rows 参数真的是行数）。
	const one = packBounds(Float32Array.of(firstCol / cellPx), Float32Array.of((lastCol + 1) / cellPx), 1);
	assert.equal(one[0], 1);
	assert.equal(one[1], 9);
});

test('packBounds: 空行写 (15, 0)，解码 (15/32, 17/32) + empty', () => {
	const cases: Array<[string, number, number]> = [
		['NaN', NaN, NaN],
		['+Infinity', 0.4, Infinity],
		['left > right', 0.6, 0.55],
		['(1, 0) 哨兵', 1, 0],
		['(0, 0) 哨兵', 0, 0],
	];
	for (const [name, l, r] of cases) {
		const words = packBounds(Float32Array.of(l), Float32Array.of(r), 1);
		assert.equal(words[0] >>> 0, 15, `${name}: 左字应该是空行标记`);
		assert.equal(words[1] >>> 0, 0, `${name}: 右字应该是空行标记`);
		const row = unpackRow(words, 0);
		assert.deepEqual(row, { left: EMPTY_LEFT, right: EMPTY_RIGHT, empty: true }, `${name}: 解码`);
	}

	// 只有第 3 行空，其它行不受影响。
	const left = new Float32Array([0.4, 0.4, 0.4, NaN, 0.4, 0.4, 0.4, 0.4]);
	const right = new Float32Array([0.6, 0.6, 0.6, NaN, 0.6, 0.6, 0.6, 0.6]);
	const words = packBounds(left, right, 8);
	for (let r = 0; r < 8; r++) {
		const row = unpackRow(words, r);
		if (r === 3) {
			assert.equal(row.empty, true, '第 3 行应该是空行');
			assert.equal(row.left, EMPTY_LEFT);
			assert.equal(row.right, EMPTY_RIGHT);
		} else {
			assert.equal(row.empty, false, `第 ${r} 行不该是空行`);
			assert.equal(row.left, 12 / 32); // floor(0.4*32) = 12
			assert.equal(row.right, 20 / 32); // ceil(0.6*32) - 17 = 20 - 17 = 3
			assert.equal((words[1] >>> (r * 4)) & 15, 3);
		}
	}
});

test('packBounds: (15, 0) 冲突修正为 (14, 0)，只宽不窄', () => {
	// 真实窄条带 (0.49, 0.51)：左 15、右存 0，正好撞上空行标记。
	const trueLeft = 0.49;
	const trueRight = 0.51;
	assert.equal(Math.floor(trueLeft * 32), 15, '前提：左边界会算成 15');
	assert.equal(Math.ceil(trueRight * 32) - 17, 0, '前提：右边界会算成 0');

	const words = packBounds(Float32Array.of(trueLeft), Float32Array.of(trueRight), 1);
	assert.equal((words[0] >>> 0) & 15, 14, '左 nibble 必须退到 14');
	assert.equal((words[1] >>> 0) & 15, 0, '右 nibble 保持 0');

	const row = unpackRow(words, 0);
	assert.equal(row.empty, false, '真实条带不能被当成空行');
	assert.equal(row.left, 14 / 32);
	assert.equal(row.right, 17 / 32);
	assert.ok(row.left <= trueLeft, '修正后仍然只宽不窄（左）');
	assert.ok(row.right >= trueRight, '修正后仍然只宽不窄（右）');

	// (14, 0) 本身是合法条带，不该被动。
	const keep = packBounds(Float32Array.of(14 / 32), Float32Array.of(17 / 32), 1);
	assert.equal((keep[0] >>> 0) & 15, 14);
	assert.equal((keep[1] >>> 0) & 15, 0);
	assert.equal(unpackRow(keep, 0).empty, false);
});

test('packBounds: 只宽不窄（2000 行随机 + 手写边界值）', () => {
	const rand = mulberry32(20240607);
	const pairs: Array<[number, number]> = [];
	for (let n = 0; n < 2000; n++) {
		pairs.push([Math.fround(rand() * 0.5), Math.fround(0.5 + rand() * 0.5)]);
	}
	pairs.push([0, 1], [0, 0.5], [0.5, 1], [0.5, 0.5], [0.49, 0.51], [0.46875, 0.53125], [0.03125, 0.8125]);

	for (const [l, r] of pairs) {
		const words = packBounds(Float32Array.of(l), Float32Array.of(r), 1);
		const row = unpackRow(words, 0);
		const what = `left=${l} right=${r}`;

		assert.ok((words[0] >>> 0) <= 0xffffffff && (words[1] >>> 0) <= 0xffffffff, `${what}: 越过 uint32`);
		assert.ok(row.left <= l + 1e-9, `${what}: 左边界被收窄到 ${row.left}`);
		assert.ok(row.right >= r - 1e-9, `${what}: 右边界被收窄到 ${row.right}`);
		assert.ok(row.left >= 0 && row.left <= 0.5, `${what}: 左边界越界 ${row.left}`);
		assert.ok(row.right >= 0.5 && row.right <= 1, `${what}: 右边界越界 ${row.right}`);
		// 1/32 网格。
		assert.ok(Math.abs(row.left * 32 - Math.round(row.left * 32)) <= 1e-9, `${what}: 左边界不在 1/32 网格上`);
		assert.ok(Math.abs(row.right * 32 - Math.round(row.right * 32)) <= 1e-9, `${what}: 右边界不在 1/32 网格上`);

		if (!row.empty) {
			assert.ok(row.left <= row.right, `${what}: 左边界跑到右边界右边`);
			// 非空行的 (15, *) 合法（参考资产里就有），只有 (15, 0) 是标记。
			assert.ok(!((words[0] >>> 0) === 15 && (words[1] >>> 0) === 0), `${what}: 非空行撞上空行标记`);
		}
	}
});

test('unpackRow: 8 行互不串位，bit 31 不变成负数', () => {
	const rows = 8;
	const left = new Float32Array(rows);
	const right = new Float32Array(rows);
	for (let r = 0; r < rows; r++) {
		left[r] = 0.1 + 0.01 * (r + 1);
		right[r] = 0.99 - 0.02 * r;
	}
	const words = packBounds(left, right, rows);

	for (let r = 0; r < rows; r++) {
		const ql = (words[0] >>> (r * 4)) & 15;
		const qr = (words[1] >>> (r * 4)) & 15;
		assert.equal(ql, Math.min(15, Math.floor(left[r] * 32)), `第 ${r} 行左 nibble`);
		assert.equal(qr, Math.max(0, Math.ceil(right[r] * 32) - 17), `第 ${r} 行右 nibble`);
	}

	// 只有第 7 行有内容，且该行左右 nibble 都非零：两个字都被推到 bit 31 以上，
	// 仍是正数（>>> 0 的功劳，写成 |0 这里会变成负数）。
	const onlyLast = packBounds(
		new Float32Array([NaN, NaN, NaN, NaN, NaN, NaN, NaN, 0.49]),
		new Float32Array([NaN, NaN, NaN, NaN, NaN, NaN, NaN, 0.9]),
		rows,
	);
	assert.equal(onlyLast[0], 0xffffffff); // 空行 nibble 15 + 第 7 行 15
	assert.equal(onlyLast[1], 0xc0000000); // 第 7 行存值 ceil(0.9*32)-17 = 12
	assert.ok(onlyLast[0] > 0 && onlyLast[1] > 0, '第 7 行必须把两个字推到 bit 31 以上仍是正数');
	assert.deepEqual(unpackRow(onlyLast, 7), { left: 15 / 32, right: 29 / 32, empty: false });
	for (let r = 0; r < 7; r++) assert.equal(unpackRow(onlyLast, r).empty, true);

	// row 越界直接抛，不静默取错行。
	assert.throws(() => unpackRow([0, 0], -1), RangeError);
	assert.throws(() => unpackRow([0, 0], 8), RangeError);
	assert.throws(() => packBounds(new Float32Array(3), new Float32Array(3), 8), RangeError);
	assert.throws(() => packBounds(new Float32Array(8), new Float32Array(8), 9), RangeError);
});

test('unpackRow / packBounds: 参考资产里的字（> 2^31）解码与重打包自洽', () => {
	// 取自 kvy-ref/impostorData.json 的前几帧，全部 > 0x7fffffff。
	const refWords: Array<[number, number]> = [
		[2843189228, 914911778],
		[2575867884, 913863186],
		[4185430734, 91714592],
		[4220029407, 75007504],
	];

	let empties = 0;
	let narrowRight = 0; // 右 nibble 0 但不是空行
	let leftAt15 = 0; // 左 nibble 15 但不是空行

	for (const words of refWords) {
		assert.ok((words[0] >>> 0) > 0x7fffffff, '样本必须落在 uint32 高半区，否则测不出 >> 的符号错误');

		for (let r = 0; r < 8; r++) {
			const ql = (words[0] >>> (r * 4)) & 15;
			const qr = (words[1] >>> (r * 4)) & 15;
			const row = unpackRow(words, r);
			const what = `words=[${words}] row=${r}`;

			assert.equal(row.empty, ql === 15 && qr === 0, `${what}: empty 判定必须只看 (15, 0)`);

			if (row.empty) {
				empties++;
				assert.equal(row.left, EMPTY_LEFT);
				assert.equal(row.right, EMPTY_RIGHT);
				const again = packBounds(Float32Array.of(NaN), Float32Array.of(NaN), 1);
				assert.equal((again[0] >>> 0) & 15, ql, `${what}: 空行重打包左 nibble`);
				assert.equal((again[1] >>> 0) & 15, qr, `${what}: 空行重打包右 nibble`);
				continue;
			}

			if (qr === 0) narrowRight++;
			if (ql === 15) leftAt15++;

			assert.ok(row.left >= 0 && row.left <= 0.5, `${what}: 左边界越界 ${row.left}`);
			assert.ok(row.right >= 0.5 && row.right <= 1, `${what}: 右边界越界 ${row.right}`);
			assert.ok(row.left <= row.right, `${what}: 左右反了`);

			// 解码值重新打包必须回到同一个 nibble（量化是幂等的）。
			const again = packBounds(Float32Array.of(row.left), Float32Array.of(row.right), 1);
			assert.equal((again[0] >>> 0) & 15, ql, `${what}: 重打包左 nibble 漂了`);
			assert.equal((again[1] >>> 0) & 15, qr, `${what}: 重打包右 nibble 漂了`);
			assert.equal(unpackRow(again, 0).empty, false);
		}
	}

	// 这几帧里既有空行，也有贴着中线的窄条带，还有左 15 的合法行：
	// 三条分支都被覆盖到了，测试才算真的跑到。
	assert.ok(empties > 0, '样本里没有空行，覆盖不到空行分支');
	assert.ok(narrowRight > 0, '样本里没有右 nibble 0 的非空行，覆盖不到窄条带');
	assert.ok(leftAt15 > 0, '样本里没有左 nibble 15 的非空行：15 不是空行的必要条件');
});

// —— toHalves ——

test('toHalves: 每帧 4 个数 [leftLo, leftHi, rightLo, rightHi]，能拼回 uint32', () => {
	const words: Array<[number, number]> = [
		[2843189228, 914911778],
		[0, 0],
		[0xffffffff, 0xffffffff],
		[1, 0x80000000],
		[0xf0000000, 0x0000000f],
	];
	const halves = toHalves(words);

	assert.equal(halves.length, words.length * 4);
	for (let k = 0; k < words.length; k++) {
		const [l, r] = words[k];
		assert.equal(halves[k * 4 + 0], l & 0xffff, `帧 ${k} leftLo`);
		assert.equal(halves[k * 4 + 1], l >>> 16, `帧 ${k} leftHi`);
		assert.equal(halves[k * 4 + 2], r & 0xffff, `帧 ${k} rightLo`);
		assert.equal(halves[k * 4 + 3], r >>> 16, `帧 ${k} rightHi`);

		// shader 侧：word = lo + hi * 65536。
		assert.equal(halves[k * 4 + 0] + halves[k * 4 + 1] * 65536, l >>> 0, `帧 ${k} 左字拼不回去`);
		assert.equal(halves[k * 4 + 2] + halves[k * 4 + 3] * 65536, r >>> 0, `帧 ${k} 右字拼不回去`);

		for (let q = 0; q < 4; q++) {
			assert.ok(Number.isInteger(halves[k * 4 + q]), `帧 ${k} 第 ${q} 个半字必须是整数`);
			assert.ok(halves[k * 4 + q] >= 0 && halves[k * 4 + q] <= 0xffff, `帧 ${k} 第 ${q} 个半字越界`);
		}
	}
});

test('toHalves → 拼回 → unpackRow 与直接解码逐行一致（8×8 全帧）', () => {
	const spec = makeSpec(8);
	const halves = toHalves(spec.packed);
	assert.equal(halves.length, 64 * 4);

	for (let k = 0; k < spec.packed.length; k++) {
		const lw = halves[k * 4 + 0] + halves[k * 4 + 1] * 65536;
		const rw = halves[k * 4 + 2] + halves[k * 4 + 3] * 65536;
		const rebuilt: [number, number] = [lw, rw];
		assert.equal(lw, spec.packed[k][0] >>> 0, `帧 ${k} 左字`);
		assert.equal(rw, spec.packed[k][1] >>> 0, `帧 ${k} 右字`);

		for (let r = 0; r < spec.rows; r++) {
			assert.deepEqual(unpackRow(rebuilt, r), unpackRow(spec.packed[k], r), `帧 ${k} 行 ${r}`);
		}
	}
});

// —— validateSpec ——

test('validateSpec: 接受完整 spec、忽略未知字段、返回同一对象', () => {
	for (const grid of GRIDS) {
		const spec = makeSpec(grid);
		const got = validateSpec(spec);
		assert.equal(got, spec, '应原样返回，不做拷贝也不做修补');
		assert.equal(got.grid, grid);
		assert.equal(got.packed.length, grid * grid);
	}

	// 加字段不升版本。
	const withExtra = { ...makeSpec(8), note: 'hello', surface: { a: 1 } };
	assert.equal(validateSpec(withExtra).version, 1);

	// 参考资产的数值形状（radius / center / silhouette 均值）要能过。
	const refShaped = makeSpec(8, 8, {
		radius: 3.721,
		center: [-0.039, 3.39, 0.064],
		silhouette: new Array(64).fill(0.5039),
	});
	assert.equal(validateSpec(refShaped).radius, 3.721);
});

test('validateSpec: 拒绝坏输入', () => {
	const patch = (over: Record<string, unknown>): unknown => Object.assign(makeSpec(), over);
	const without = (key: string): unknown => {
		const s: any = makeSpec();
		delete s[key];
		return s;
	};

	const cases: Array<[string, () => unknown]> = [
		['null', () => null],
		['undefined', () => undefined],
		['字符串', () => 'impostor'],
		['数组', () => []],
		['缺 version', () => without('version')],
		['version=0', () => patch({ version: 0 })],
		['version=2（更高版本必须拒绝，不做尽力而为）', () => patch({ version: 2 })],
		['version=1.5', () => patch({ version: 1.5 })],
		['grid=0', () => patch({ grid: 0 })],
		['grid=3.5', () => patch({ grid: 3.5 })],
		['grid=65', () => patch({ grid: 65 })],
		['rows=0', () => patch({ rows: 0 })],
		['rows=9（两个 uint32 放不下 9 行）', () => patch({ rows: 9 })],
		['rows=12', () => patch({ rows: 12 })],
		['radius=0', () => patch({ radius: 0 })],
		['radius=NaN', () => patch({ radius: NaN })],
		['radius=Infinity', () => patch({ radius: Infinity })],
		['radius 是字符串', () => patch({ radius: '3.721' })],
		['center 长度 2', () => patch({ center: [0, 1] })],
		['center 含 NaN', () => patch({ center: [0, 1, NaN] })],
		['center 是字符串', () => patch({ center: '0,0,0' })],
		['packed 少一帧', () => patch({ packed: makeSpec().packed.slice(0, -1) })],
		['packed 项长度 3', () => patch({ packed: [...makeSpec().packed.slice(1), [1, 2, 3]] })],
		['packed 用 int32 负数（说明有人写了 |0）', () => patch({ packed: [...makeSpec().packed.slice(1), [-1451778068, 0]] })],
		['packed 非整数', () => patch({ packed: [...makeSpec().packed.slice(1), [1.5, 0]] })],
		['packed 超 uint32', () => patch({ packed: [...makeSpec().packed.slice(1), [2 ** 32, 0]] })],
		['silhouette 少一帧', () => patch({ silhouette: makeSpec().silhouette.slice(0, -1) })],
		['silhouette 负数', () => patch({ silhouette: [...makeSpec().silhouette.slice(1), -0.1] })],
		['silhouette NaN', () => patch({ silhouette: [...makeSpec().silhouette.slice(1), NaN] })],
		['atlas 缺失', () => without('atlas')],
		['atlas 是数组', () => patch({ atlas: [] })],
		['atlas.cellPx=0', () => patch({ atlas: { cellPx: 0, albedo: 'a.webp', normalDepth: 'n.webp' } })],
		['atlas.cellPx 非整数', () => patch({ atlas: { cellPx: 256.5, albedo: 'a.webp', normalDepth: 'n.webp' } })],
		['atlas.cellPx 过大', () => patch({ atlas: { cellPx: 8193, albedo: 'a.webp', normalDepth: 'n.webp' } })],
		['atlas.albedo 空串', () => patch({ atlas: { cellPx: 256, albedo: '', normalDepth: 'n.webp' } })],
		['atlas.normalDepth 非字符串', () => patch({ atlas: { cellPx: 256, albedo: 'a.webp', normalDepth: 3 } })],
		['parallaxSteps=-1', () => patch({ parallaxSteps: -1 })],
		['parallaxSteps=3', () => patch({ parallaxSteps: 3 })],
		['parallaxSteps=1.5', () => patch({ parallaxSteps: 1.5 })],
		['source 缺失', () => without('source')],
		['source 是 null', () => patch({ source: null })],
		['source.format 空串', () => patch({ source: { format: '', unitScale: 1, unitScaleMode: 'auto' } })],
		['source.unitScale=0', () => patch({ source: { format: 'glb', unitScale: 0, unitScaleMode: 'auto' } })],
		['source.unitScale 缺失', () => patch({ source: { format: 'glb', unitScaleMode: 'auto' } })],
		['source.unitScaleMode 缺失', () => patch({ source: { format: 'glb', unitScale: 1 } })],
	];

	for (const [name, make] of cases) {
		assert.throws(() => validateSpec(make()), TypeError, `${name} 应该被拒绝`);
	}

	// 报错必须点名字段，不然排障时只能猜。
	assert.throws(() => validateSpec(patch({ radius: 0 })), /radius/);
	assert.throws(() => validateSpec(patch({ grid: 0 })), /grid/);
	assert.throws(() => validateSpec(patch({ version: 2 })), /version/);
	assert.throws(() => validateSpec(patch({ parallaxSteps: 3 })), /parallaxSteps/);
});
