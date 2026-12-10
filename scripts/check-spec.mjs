// 验证第 4 章的编码契约与第 6 章的取整例子。零输出即通过。
// 这两条是文档里最容易写错、又最容易用代码证伪的地方。
const problems = [];

// frameDirection(i,j) 与 shader 编码互为逆
const grid = 8, G1 = grid - 1;
const frameDirection = (i, j) => {
	const ex = (i / G1) * 2 - 1, ey = (j / G1) * 2 - 1;
	const px = (ex + ey) / 2, py = (ex - ey) / 2;
	const v = [px, 1 - Math.abs(px) - Math.abs(py), -py];
	const L = Math.hypot(...v);
	return v.map(x => x / L);
};
const encode = ([x, y, z]) => {
	const bx = x, by = -z, bz = Math.max(y, 0);
	const s = Math.abs(bx) + Math.abs(by) + bz;
	const p = [bx / s, by / s];
	return [((p[0] + p[1]) * 0.5 + 0.5) * G1, ((p[0] - p[1]) * 0.5 + 0.5) * G1];
};
for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
	const [gx, gy] = encode(frameDirection(i, j));
	if (Math.round(gx) !== i || Math.round(gy) !== j) problems.push(`frame (${i},${j}) 编码回到 (${gx.toFixed(3)},${gy.toFixed(3)})`);
	if (Math.abs(gx - i) > 1e-4 || Math.abs(gy - j) > 1e-4) problems.push(`frame (${i},${j}) 往返误差超过 1e-4`);
}

// 第 6 章的取整例子：cell 256，首列 10，末列 201，期望 (1/32, 26/32)
const S = 256, first = 10, last = 201;
const qmin = Math.max(0, Math.min(15, Math.floor(first / S * 32)));
const qmax = Math.max(17, Math.min(32, Math.ceil((last + 1) / S * 32))) - 17;
if (qmin !== 1) problems.push(`左边界 q 期望 1，得到 ${qmin}`);
if (qmax !== 9) problems.push(`右边界存值期望 9，得到 ${qmax}`);
if ((qmin / 32).toFixed(5) !== "0.03125") problems.push(`左边界值期望 0.03125，得到 ${(qmin / 32).toFixed(5)}`);
if (((qmax + 17) / 32).toFixed(5) !== "0.81250") problems.push(`右边界值期望 0.81250，得到 ${((qmax + 17) / 32).toFixed(5)}`);

// 空行标记与冲突修正
const isMarker = (ql, qr) => ql === 15 && qr === 0;
if (!isMarker(15, 0)) problems.push("空行标记判定失效");
if (isMarker(14, 0)) problems.push("窄条带被误判成空行");

if (problems.length) { console.log(problems.join("\n")); process.exit(1); }
