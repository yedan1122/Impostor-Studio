// 守护进程：父进程被强杀（任务管理器、timeout、崩溃）时替它回收浏览器。
// 只认一个 profile 字符串，别的什么都不碰。
import fs from 'node:fs';
import { reapProfile, rmProfile } from './kill-tree.mjs';

import os from 'node:os';
import path from 'node:path';

const [profile, deadlineAt, parentPidArg] = process.argv.slice(2);
const parentPid = Number(parentPidArg) || 0;
const lockFile = path.join(fs.realpathSync(os.tmpdir()), 'impostor-browser.lock');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const heartbeat = `${profile}.heartbeat`;

async function main() {
	const until = Number(deadlineAt) || Date.now() + 150000;
	for (;;) {
		await sleep(2000);
		// 心跳消失 = 父进程正常收尾，守护进程没活了
		if (!fs.existsSync(heartbeat)) return;
		let age = Infinity;
		try { age = Date.now() - fs.statSync(heartbeat).mtimeMs; } catch {}
		// 心跳停更超过 15 秒，说明父进程被硬杀或卡死，不等截止时间
		if (age > 15000) break;
		if (Date.now() > until) break;
	}
	try { reapProfile(profile); } catch {}
	try { rmProfile(profile); } catch {}
	try { fs.rmSync(heartbeat, { force: true }); } catch {}
	// 父进程被硬杀时锁还留着。确认锁属于它，就一起清掉
	try {
		const held = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
		if (held.pid === parentPid) fs.rmSync(lockFile, { force: true });
	} catch {}
}

main().then(() => process.exit(0));
