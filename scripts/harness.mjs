// 验收脚手架：静态服务 + 一个浏览器，生命周期全部交给 lib/browser。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { acquireLock, releaseLock, launchBrowser, withDeadline, onInterrupt, waitFor, LockBusyError } from './lib/browser.mjs';

const READY_POLL_MS = 20000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portFree(port) {
	return new Promise((resolve) => {
		const srv = net.createServer();
		srv.once('error', () => resolve(false));
		srv.once('listening', () => srv.close(() => resolve(true)));
		srv.listen(port, '127.0.0.1');
	});
}

export async function withPage(opts, fn) {
	const {
		port = 5188,
		cdpPort = 9341,
		entry = '/verify.html',
		ready = 'window.__ready === true',
		timeoutMs = 180000,
		evalTimeoutMs = 90000,
		software = process.env.IMPOSTOR_GPU !== '1',
		executable,
	} = opts;

	// 先拿跨进程锁，再查端口：不同端口的两条命令也要串行
	acquireLock({ port });
	if (!(await portFree(port))) { releaseLock(); throw new Error(`端口 ${port} 被占用，换个端口再跑`); }

	const server = spawn(process.execPath, ['scripts/serve.mjs', String(port)], { stdio: 'ignore', windowsHide: true });
	let session = null;

	const closeAll = async () => {
		try { if (session) await session.close(); } catch (e) { console.error('浏览器清理失败：', e.message); }
		releaseLock();
		// 等服务器真的退出，端口才算释放
		if (server.exitCode === null) {
			const exited = new Promise((res) => server.once('exit', res));
			try { server.kill('SIGKILL'); } catch {}
			await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
		}
	};
	onInterrupt(closeAll);

	try {
		await waitFor(async () => (await fetch(`http://127.0.0.1:${port}${entry}`)).ok, 10000, `静态服务器 ${port}`);

		session = await launchBrowser({ port, cdpPort, software, entry, timeoutMs, evalTimeoutMs, executable, lockHeld: true });

		// 着色器编译失败走 console.error，不抛异常，必须单独抓
		const errors = session.events;
		await session.send('Runtime.enable').catch(() => {});

		await withDeadline(timeoutMs, () => waitFor(async () => session.evaluate(ready, 5000), READY_POLL_MS, '页面就绪'));

		const ctx = {
			evaluate: session.evaluate,
			send: session.send,
			errors,
			root: process.cwd(),
		};
		return await withDeadline(timeoutMs, () => fn(ctx));
	} finally {
		await closeAll();
	}
}

export function writeReport(name, lines) {
	const dir = path.join(process.cwd(), 'artifacts');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, name), lines.join('\n'), 'utf8');
}

export { LockBusyError };
