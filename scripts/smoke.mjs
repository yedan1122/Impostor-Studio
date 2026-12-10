// 低负载冒烟：只起一个浏览器、开一个页面、读一行标题，不烘焙不 WebGL 压力。
// 用法：node scripts/smoke.mjs [--mode success|timeout|bad-edge|slow]
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withPage } from './harness.mjs';
import { countOwned, LockBusyError } from './lib/browser.mjs';

const mode = (process.argv.find((a) => a.startsWith('--mode=')) ?? '--mode=success').split('=')[1];
const PORT = 5195, CDP = 9345;
const lockFile = path.join(fs.realpathSync(os.tmpdir()), 'impostor-browser.lock');

const waitPortFree = async (ms = 3000) => {
	const t0 = Date.now();
	for (;;) { if (await portFree()) return true; if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 100)); }
};

const portFree = () => new Promise((resolve) => {
	const srv = net.createServer();
	srv.once('error', () => resolve(false));
	srv.once('listening', () => srv.close(() => resolve(true)));
	srv.listen(PORT, '127.0.0.1');
});

const report = (extra) => console.log(JSON.stringify({ mode, ...extra }));

try {
	const t0 = Date.now();
	const result = await withPage(
		{
			port: PORT, cdpPort: CDP, entry: '/verify.html',
			timeoutMs: mode === 'timeout' ? 1500 : 45000,
			evalTimeoutMs: 20000,
			executable: mode === 'bad-edge' ? 'C:/definitely/not/edge.exe' : undefined,
		},
		async ({ evaluate, errors }) => {
			if (mode === 'slow') await new Promise((r) => setTimeout(r, 30000));
			if (mode === 'timeout') await new Promise((r) => setTimeout(r, 5000));
			const title = await evaluate('document.title');
			return { title, errors: errors.length };
		},
	);

	// withPage 返回时浏览器已关闭，这里核对残留
	const owned = fs.existsSync(lockFile) ? -1 : 0;
	report({
		ok: true,
		title: result.title,
		ms: Date.now() - t0,
		lockReleased: !fs.existsSync(lockFile),
		portReleased: await waitPortFree(),
		ownedProfilesLeft: owned,
		tempProfilesLeft: fs.readdirSync(fs.realpathSync(os.tmpdir())).filter((f) => f.startsWith('impostor-') && !f.endsWith('.lock') && !f.endsWith('.heartbeat')).length,
	});
	process.exit(0);
} catch (e) {
	const busy = e instanceof LockBusyError;
	const crashed = e.constructor?.name === 'Error' && /ENOENT|启动失败/.test(e.message);
	report({
		ok: false,
		kind: busy ? 'lock-busy' : e.constructor?.name ?? 'Error',
		message: e.message.slice(0, 120),
		lockReleased: !fs.existsSync(lockFile),
		portReleased: await waitPortFree(),
		tempProfilesLeft: fs.readdirSync(fs.realpathSync(os.tmpdir())).filter((f) => f.startsWith('impostor-') && !f.endsWith('.lock') && !f.endsWith('.heartbeat')).length,
		expected: mode === 'timeout' || mode === 'bad-edge' ? '应该失败' : '不该失败',
	});
	process.exit(mode === 'timeout' || mode === 'bad-edge' ? 0 : 1);
}
