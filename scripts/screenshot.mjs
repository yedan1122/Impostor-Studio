// 预览截图：一次一个浏览器，用完就走。用法：node scripts/screenshot.mjs [mode] [outName]
import fs from 'node:fs';
import path from 'node:path';
import { withPage } from './harness.mjs';

const mode = process.argv[2] ?? 'parallax';
const outName = process.argv[3] ?? `demo-${mode}.png`;
const wire = process.argv.includes('--wire');
const ghost = process.argv.includes('--ghost');

fs.mkdirSync(path.join(process.cwd(), 'artifacts', 'ref'), { recursive: true });
fs.copyFileSync('C:/Users/yedan/kvy-ref/CommonTree_1.glb', 'artifacts/ref/subject.glb');

const result = await withPage(
	{ port: 5191, cdpPort: 9350, entry: '/index.html', ready: 'typeof window.__impostor === "object"', timeoutMs: 180000 },
	async ({ evaluate, send }) => {
		const status = await evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/ref/subject.glb')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'tree.glb'));
			window.__impostor.setMode('${mode}');
			window.__impostor.setToggle('wire', ${wire});
			window.__impostor.setToggle('ghost', ${ghost});
			await new Promise((r) => setTimeout(r, 900));
			return document.getElementById('status').textContent;
		})()`, 150000);
		const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
		fs.writeFileSync(path.join('artifacts', outName), Buffer.from(shot.data, 'base64'));
		return { status, bytes: fs.statSync(path.join('artifacts', outName)).size };
	},
);

console.log('status:', result.status);
console.log('saved:', path.join('artifacts', outName), result.bytes, 'bytes');
