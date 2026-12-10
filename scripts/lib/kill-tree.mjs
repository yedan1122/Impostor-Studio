// 进程清理工具
//
// 为什么不能只靠 child.kill()：
// 1) `spawn(msedge, ...)` 返回的 PID 只是启动壳，Edge 会立刻另起一个真正的浏览器进程，
//    原来的 PID 随即退出 —— taskkill 会报「找不到进程」，等于什么都没杀。
// 2) 即便杀到浏览器进程，只 kill 父进程不带 /T，renderer / gpu-process 会变孤儿常驻吃 CPU
//    （SwiftShader 软件渲染时尤其致命）。
// 所以统一按 --user-data-dir=<profile> 反查真正的进程树，用 taskkill /T /F 整棵结束。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

// 结束某个普通子进程（git/serve.mjs 这类不会自我转生的）及其子孙
export function killTree(child) {
	if (!child || child.pid === undefined) return;
	if (child.exitCode !== null || child.signalCode !== null) return;
	try {
		spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
	} catch {}
	try { child.kill('SIGKILL'); } catch {}
}

function psCommand(script) {
	return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
		stdio: 'ignore',
		timeout: 20000,
		windowsHide: true,
	});
}

// 按 profile 目录反查并结束该浏览器整棵进程树（同步，可在 'exit'/SIGTERM 里用）
export function reapProfile(profile) {
	if (!profile) return;
	// Edge 的命令行里分隔符可能是 \ 也可能是 /，两种都匹配，否则 count 永远 0
	const raw = String(profile).replace(/'/g, "''");
	const back = raw.replace(/\//g, '\\');
	const fwd = raw.replace(/\\/g, '/');
	const match = `($_.CommandLine -like '*${back}*' -or $_.CommandLine -like '*${fwd}*')`;
	const script = [
		`$all = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { ${match} })`,
		// 真正的浏览器主进程：带 user-data-dir 且没有 --type=（renderer/gpu/utility 都带 --type=）
		`$roots = @($all | Where-Object { $_.CommandLine -notlike '*--type=*' })`,
		`foreach ($r in $roots) { & taskkill /PID $r.ProcessId /T /F 2>&1 | Out-Null }`,
		// 兜底：整树命令可能因转生/权限漏掉几个，再按 profile 逐个清掉
		`$left = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { ${match} })`,
		`foreach ($x in $left) { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue }`,
	].join('; ');
	psCommand(script);
}

// 该 profile 还剩多少个 msedge 进程（调试/自检用）
export function countProfile(profile) {
	if (!profile) return 0;
	const raw = String(profile).replace(/'/g, "''");
	const back = raw.replace(/\//g, '\\');
	const fwd = raw.replace(/\\/g, '/');
	const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
		`@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { ($_.CommandLine -like '*${back}*' -or $_.CommandLine -like '*${fwd}*') }).Count`,
	], { encoding: 'utf8', timeout: 20000, windowsHide: true });
	const n = parseInt((r.stdout || '').trim(), 10);
	return Number.isFinite(n) ? n : -1;
}

// 删临时 profile；子进程刚被杀时目录句柄可能还没释放，多试几次
export function rmProfile(dir) {
	if (!dir) return false;
	for (let i = 0; i < 12; i++) {
		try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch {}
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
	}
	return false;
}

// 让子进程不再持有事件循环：spawn 的子进程默认会让脚本无法自然退出，
// 只能被外部超时强杀 —— 那是在杀父进程，子进程当场变孤儿。
// 调用后脚本干完活就能自己结束，退出时再由 onCleanup 收尾。
export function detach(...children) {
	for (const c of children) { try { c.unref?.(); } catch {} }
}

// 正常退出 / Ctrl-C / 被 timeout/kill 都要清理
export function onCleanup(fn) {
	let ran = false;
	const run = (code) => {
		if (ran) return;
		ran = true;
		try { fn(); } finally { if (code !== undefined) process.exit(code); }
	};
	process.on('exit', () => run());
	process.on('SIGINT', () => run(130));
	process.on('SIGTERM', () => run(143));
	process.on('SIGHUP', () => run(129));
}
