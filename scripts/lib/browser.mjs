// 一个浏览器生命周期：单实例锁、有界超时、按专属临时 profile 回收。
// 规矩三条，写在最前面：
// 1. 只回收 --user-data-dir 精确等于本次 profile 的 msedge.exe
// 2. 不按镜像名杀，不按端口杀，不做宽泛子串匹配
// 3. 正常退出、抛错、超时、Ctrl-C 四条路径都必须走到同一个 close()
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reapProfile, rmProfile } from './kill-tree.mjs';

export const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const TMP = fs.realpathSync(os.tmpdir());
const LOCK_FILE = path.join(TMP, 'impostor-browser.lock');
const STARTUP_MS = 20000;
const CLOSE_MS = 8000;
const HEARTBEAT_MS = 2000;
const STALE_HEARTBEAT_MS = 15000;
const MAX_LOCK_AGE_MS = 15 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class LockBusyError extends Error {}
export class TimeoutError extends Error {}

/** 本进程拥有的 profile 目录。必须落在系统临时目录下，前缀固定。 */
export function makeProfile(prefix = 'impostor-') {
	return fs.mkdtempSync(path.join(TMP, prefix));
}

/**
 * 回收前的护栏：只允许回收系统临时目录下、前缀为 impostor- 的目录。
 * 这一层是防止有人把 Roaming 下的真实配置目录传进来。
 */
export function assertOwnedProfile(profile) {
	const p = path.resolve(String(profile));
	const real = (() => { try { return fs.realpathSync(p); } catch { return p; } })();
	const base = path.basename(real);
	if (!real.toLowerCase().startsWith(TMP.toLowerCase())) throw new Error(`拒绝回收：不在临时目录内 ${real}`);
	if (!/^impostor-[A-Za-z0-9-]+$/.test(base)) throw new Error(`拒绝回收：目录名不是本项目的 profile ${base}`);
	if (/Microsoft|Chrome|Edge|Roaming/i.test(real)) throw new Error(`拒绝回收：命中受保护路径 ${real}`);
	return real;
}

function pidAlive(pid) {
	try { process.kill(pid, 0); return true; } catch { return false; }
}

/** 跨进程单实例锁。重叠的验收命令会在这一步被拒绝，不会起第二个浏览器。 */
export function acquireLock(info = {}) {
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = fs.openSync(LOCK_FILE, 'wx');
			fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), ...info }));
			fs.closeSync(fd);
			return LOCK_FILE;
		} catch (e) {
			if (e.code !== 'EEXIST') throw e;
			let held = null;
			try { held = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')); } catch { /* 坏文件按陈旧处理 */ }
			const stale = !held || !held.pid || !pidAlive(held.pid) || Date.now() - (held.at ?? 0) > MAX_LOCK_AGE_MS;
			if (!stale) throw new LockBusyError(`已有验收在跑（pid ${held.pid}，${Math.round((Date.now() - held.at) / 1000)} 秒前加锁）`);
			try { fs.rmSync(LOCK_FILE, { force: true }); } catch {}
		}
	}
	throw new LockBusyError('锁竞争失败');
}

export function releaseLock() {
	try { fs.rmSync(LOCK_FILE, { force: true }); } catch {}
}

/** 独立守护进程：父进程被强杀时负责回收。它只看心跳文件，不信任父进程的退出回调。 */
function spawnSupervisor(profile, deadlineAt) {
	const script = path.join(import.meta.dirname, 'supervisor.mjs');
	const child = spawn(process.execPath, [script, profile, String(deadlineAt), String(process.pid)], {
		detached: true, stdio: 'ignore', windowsHide: true,
	});
	child.unref();
	return child.pid;
}

export function countOwned(profile) {
	const real = assertOwnedProfile(profile);
	const pat = real.replace(/'/g, "''");
	const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
		`@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${pat}*' }).Count`,
	], { encoding: 'utf8', timeout: 20000, windowsHide: true });
	const n = parseInt((r.stdout || '').trim(), 10);
	return Number.isFinite(n) ? n : -1;
}

/** 有界等待条件成立。超时抛 TimeoutError，不无限挂。 */
export async function waitFor(fn, ms, label) {
	const t0 = Date.now();
	for (;;) {
		try { const v = await fn(); if (v) return v; } catch {}
		if (Date.now() - t0 > ms) throw new TimeoutError(`超时 ${ms}ms：${label}`);
		await sleep(120);
	}
}

/**
 * 起一个浏览器并接管它的全部生命周期。
 * 返回的 session.close() 是幂等的，可以重复调用。
 */
export async function launchBrowser(opts = {}) {
	const {
		port, cdpPort, software = false, entry = '/verify.html',
		timeoutMs = 120000, evalTimeoutMs = 60000,
		executable = EDGE,
		lockHeld = false,
	} = opts;

	const profile = makeProfile();
	assertOwnedProfile(profile);
	const heartbeat = `${profile}.heartbeat`;
	// 锁通常由上层（withPage）先拿，这样不同端口的并发也会被拒
	const lock = lockHeld ? null : acquireLock({ profile, cdpPort });
	const deadlineAt = Date.now() + timeoutMs + 20000;
	const supervisorPid = spawnSupervisor(profile, deadlineAt);

	let ws = null;
	let browser = null;
	let closed = false;
	let hbTimer = null;
	const cleanupNotes = [];

	const writeHeartbeat = () => { try { fs.writeFileSync(heartbeat, String(Date.now())); } catch {} };
	writeHeartbeat();
	hbTimer = setInterval(writeHeartbeat, HEARTBEAT_MS);

	const args = ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', 'about:blank'];
	// 软件渲染是显式开关。默认走 GPU，省 CPU
	if (software) args.unshift('--enable-unsafe-swiftshader', '--disable-gpu', '--use-angle=swiftshader');

	const fail = async (err) => {
		await close();
		throw err;
	};

	const close = async () => {
		if (closed) return;
		closed = true;
		clearInterval(hbTimer);
		try { fs.rmSync(heartbeat, { force: true }); } catch {}

		// 1. 先请浏览器自己关
		try {
			if (ws && ws.readyState === 1) {
				await Promise.race([
					fetch(`http://127.0.0.1:${cdpPort}/json/version`).then(r => r.json()),
					sleep(300),
				]).catch(() => {});
			}
			await sendRaw(ws, 'Browser.close', {}, 2000).catch(() => {});
		} catch (e) { cleanupNotes.push(`Browser.close 失败：${e.message}`); }

		// 2. 等它自己退出，最多 CLOSE_MS
		for (let i = 0; i < CLOSE_MS / 100; i++) {
			if (countOwned(profile) === 0) break;
			await sleep(100);
		}

		// 3. 还在就按精确 profile 回收
		let left = countOwned(profile);
		if (left !== 0) {
			reapProfile(profile);
			for (let i = 0; i < 30; i++) { left = countOwned(profile); if (left === 0) break; await sleep(100); }
		}
		if (left !== 0) cleanupNotes.push(`回收后仍有 ${left} 个进程`);

		try { ws?.close(); } catch {}
		rmProfile(profile);
		await sendRaw(null, '', {}).catch(() => {});
		try { process.kill(supervisorPid, 0); } catch {}
		// 守护进程看到心跳消失会自己退出，这里不强杀
		releaseLock();

		if (cleanupNotes.length) throw new Error(`清理不干净：${cleanupNotes.join('；')}`);
	};

	// 独立实现一份极简 CDP 调用，避免和 harness 循环依赖
	function sendRaw(socket, method, params, timeout = evalTimeoutMs) {
		if (!socket || socket.readyState !== 1) return Promise.reject(new Error('CDP 未连接'));
		return new Promise((resolve, reject) => {
			const id = ++sendRaw.id;
			const timer = setTimeout(() => reject(new TimeoutError(`${method} 超时`)), timeout);
			const onMessage = (e) => {
				const m = JSON.parse(e.data);
				if (m.id !== id) return;
				socket.removeEventListener('message', onMessage);
				clearTimeout(timer);
				if (m.error) reject(new Error(`${method}: ${m.error.message}`));
				else resolve(m.result);
			};
			socket.addEventListener('message', onMessage);
			socket.send(JSON.stringify({ id, method, params }));
		});
	}
	sendRaw.id = 900000;

	try {
		browser = spawn(executable, args, { stdio: 'ignore', windowsHide: true });
		// 启动失败要立刻抛，不要等 20 秒 CDP 超时
		const spawnError = new Promise((_, rej) => browser.once('error', rej));
		const ready = waitFor(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok, STARTUP_MS, 'CDP 就绪');
		await Promise.race([ready, spawnError]);

		const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
		const target = list.find((t) => t.type === 'page');
		ws = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((res, rej) => {
			const t = setTimeout(() => rej(new TimeoutError('CDP WebSocket 握手超时')), 8000);
			ws.onopen = () => { clearTimeout(t); res(); };
			ws.onerror = () => { clearTimeout(t); rej(new Error('CDP WebSocket 握手失败')); };
		});

		// 页面报错与着色器编译失败都在事件里，不抛异常。统一收进 events
		const events = [];
		ws.addEventListener('message', (e) => {
			const m = JSON.parse(e.data);
			if (m.id) return;
			if (m.method === 'Runtime.exceptionThrown') events.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? 'exception');
			else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
				events.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
			}
		});

		const evaluate = async (expression, timeout = evalTimeoutMs) => {
			const r = await sendRaw(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout }, timeout + 2000);
			if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面执行失败');
			return r.result?.value;
		};

		const send = (method, params = {}) => sendRaw(ws, method, params);

		await send('Page.enable');
		await send('Runtime.enable');
		if (entry) await send('Page.navigate', { url: `http://127.0.0.1:${port}${entry}` });

		return {
			profile, port, cdpPort, evaluate, send, events,
			remaining: () => countOwned(profile),
			close,
		};
	} catch (e) {
		// 启动失败不是脏，是配置问题。清理照做，但错误原样抛出
		const notes = [];
		try { await close(); } catch (cleanupErr) { notes.push(cleanupErr.message); }
		const err = new Error(notes.length ? `${e.message}（另外：${notes.join('；')}）` : e.message);
		throw err;
	}
}

/** 整段运行套一层硬超时，到点先关浏览器再抛。 */
export async function withDeadline(ms, fn) {
	let timer;
	const timeout = new Promise((_, rej) => {
		timer = setTimeout(() => rej(new TimeoutError(`总时长超过 ${ms}ms`)), ms);
	});
	try {
		return await Promise.race([fn(), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** 中断信号统一走 close()，不让进程带着浏览器一起死。 */
export function onInterrupt(close) {
	let done = false;
	const run = async (code) => {
		if (done) return;
		done = true;
		try { await close(); } catch (e) { console.error('清理失败：', e.message); }
		process.exit(code);
	};
	for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
		process.on(sig, () => void run(code));
	}
}
