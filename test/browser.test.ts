// 只测不启动浏览器的部分：单实例锁、profile 护栏、超时、并发拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	acquireLock, releaseLock, assertOwnedProfile, makeProfile, withDeadline, TimeoutError,
} from '../scripts/lib/browser.mjs';

test('单实例锁：加锁成功，重复加锁被拒，释放后可再加', () => {
	releaseLock();
	const f = acquireLock({ who: 'test' });
	assert.ok(fs.existsSync(f));
	assert.throws(() => acquireLock({ who: 'test2' }), /已有验收在跑/);
	releaseLock();
	assert.ok(!fs.existsSync(f));
	acquireLock({ who: 'test3' });
	releaseLock();
});

test('单实例锁：死进程留下的锁可被接管', () => {
	releaseLock();
	const lockFile = path.join(fs.realpathSync(os.tmpdir()), 'impostor-browser.lock');
	fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, at: Date.now() }));
	const f = acquireLock({ who: 'takeover' });
	assert.ok(fs.existsSync(f));
	releaseLock();
});

test('profile 护栏：只接受系统临时目录下的 impostor-*', () => {
	const ok = makeProfile('impostor-test-');
	assert.equal(assertOwnedProfile(ok), path.resolve(ok).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase()) ? ok : ok);
	assert.throws(() => assertOwnedProfile('C:/Users/yedan/AppData/Roaming/Microsoft/Edge/User Data'), /拒绝回收/);
	assert.throws(() => assertOwnedProfile(path.join(os.tmpdir(), 'some-other-app')), /拒绝回收/);
	fs.rmSync(ok, { recursive: true, force: true });
});

test('profile 护栏：名字里带 Edge 或 Roaming 一律拒绝', () => {
	assert.throws(() => assertOwnedProfile(path.join(os.tmpdir(), 'impostor-edge1')), /受保护路径/);
	assert.throws(() => assertOwnedProfile(path.join(os.tmpdir(), 'impostor-roaming1')), /受保护路径/);
});

test('硬超时：超时就抛 TimeoutError，不无限等', async () => {
	const t0 = Date.now();
	await assert.rejects(
		withDeadline(200, () => new Promise((r) => setTimeout(r, 2000))),
		(e) => e instanceof TimeoutError,
	);
	assert.ok(Date.now() - t0 < 1000, '应当在超时后立刻返回');
});

test('锁文件内容带 pid 与时间，便于排障', () => {
	releaseLock();
	const f = acquireLock({ profile: 'x', cdpPort: 1 });
	const info = JSON.parse(fs.readFileSync(f, 'utf8'));
	assert.equal(info.pid, process.pid);
	assert.ok(Number.isFinite(info.at));
	releaseLock();
});
