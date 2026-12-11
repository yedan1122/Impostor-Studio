import fs from 'node:fs';
import { withPage } from './harness.mjs';
await withPage(
	{ port: 5215, cdpPort: 9370, entry: '/index.html', ready: 'typeof window.__impostor === "object"', timeoutMs: 200000 },
	async ({ evaluate, send }) => {
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		await send('Page.reload'); await new Promise(r => setTimeout(r, 1500));
		const info = await evaluate(`(async () => {
			const buf = await (await fetch('/artifacts/fixtures/teapot.fbx')).arrayBuffer();
			await window.__impostor.convertFile(new File([buf], 'teapot.fbx'));
			const r = window.__impostor.lastResult();
			return { radius: r?.spec.radius, opaque: r?.shares.opaque, strips: r?.shares.strips, status: document.getElementById('status').textContent };
		})()`, 180000);
		console.log(JSON.stringify(info));
		fs.writeFileSync('artifacts/teapot-parallax.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64'));
		await evaluate(`window.__impostor.setToggle('full', true)`);
		await new Promise(r => setTimeout(r, 500));
		fs.writeFileSync('artifacts/teapot-fullcard.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64'));
	},
);
