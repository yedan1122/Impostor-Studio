// 生成格式验收用的小模型：单位立方体的 OBJ + MTL + 棋盘贴图。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = path.join(process.cwd(), 'artifacts', 'fixtures');
fs.mkdirSync(dir, { recursive: true });

const S = 32;
const raw = Buffer.alloc((S * 3 + 1) * S);
for (let y = 0; y < S; y++) {
	for (let x = 0; x < S; x++) {
		const v = ((x >> 2) + (y >> 2)) % 2 ? 210 : 90;
		const o = y * (S * 3 + 1) + 1 + x * 3;
		raw[o] = v;
		raw[o + 1] = Math.min(255, v + 20);
		raw[o + 2] = 240 - v;
	}
}
const chunk = (type, data) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(zlib.crc32(body) >>> 0);
	return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 2;
fs.writeFileSync(path.join(dir, 'checker.png'), Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	chunk('IHDR', ihdr),
	chunk('IDAT', zlib.deflateSync(raw)),
	chunk('IEND', Buffer.alloc(0)),
]));

const H = 1;
const pts = [[-H, -H, -H], [H, -H, -H], [H, H, -H], [-H, H, -H], [-H, -H, H], [H, -H, H], [H, H, H], [-H, H, H]];
const faces = [[1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [5, 1, 4, 8]];
let obj = '# cube fixture\nmtllib cube.mtl\no cube\n';
for (const p of pts) obj += `v ${p[0]} ${p[1]} ${p[2]}\n`;
// 每个面单独一套 uv，否则整块立方体只采样到一个 texel，贴图看不出方差
const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
for (let i = 0; i < faces.length; i++) for (const c of corners) obj += `vt ${c[0]} ${c[1]}\n`;
obj += 'usemtl checker\ns off\n';
for (let i = 0; i < faces.length; i++) {
	const base = i * 4 + 1;
	obj += `f ${faces[i].map((v, k) => `${v}/${base + k}`).join(' ')}\n`;
}
fs.writeFileSync(path.join(dir, 'cube.obj'), obj);
fs.writeFileSync(path.join(dir, 'cube.mtl'), 'newmtl checker\nKd 1 1 1\nmap_Kd checker.png\n');
console.log('fixtures 写入', dir, fs.readdirSync(dir).join(', '));
