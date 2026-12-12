// 安装器与回执的纯逻辑：不碰浏览器、不碰 Unity。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE_FILES, packageHash } from '../src/installer.ts';
import { judgeReceipt } from '../src/receipt.ts';

test('PACKAGE_FILES 与实际包目录一致', () => {
	const root = path.join(process.cwd(), 'unity', 'com.yedan.impostor-studio');
	const onDisk: string[] = [];
	const walk = (dir: string, prefix = '') => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			const rel = prefix ? `${prefix}/${e.name}` : e.name;
			if (e.isDirectory()) walk(path.join(dir, e.name), rel);
			else if (!e.name.endsWith('.meta')) onDisk.push(rel);
		}
	};
	walk(root);
	assert.deepEqual([...PACKAGE_FILES].sort(), onDisk.sort(), '安装清单必须覆盖包内每个文件');
});

test('packageHash 只由路径与内容决定', () => {
	const a = [{ path: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }];
	const b = [{ path: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }];
	const c = [{ path: 'a.txt', bytes: new Uint8Array([1, 2, 4]) }];
	assert.equal(packageHash(a), packageHash(b));
	assert.notEqual(packageHash(a), packageHash(c));
});

test('回执：匹配安装才接受', () => {
	const expect = { installId: 'inst-1', packageHash: 'abc' };
	assert.deepEqual(judgeReceipt({ installId: 'inst-1', packageHash: 'abc', status: 'loaded', seq: 1, at: 't' }, expect), { ok: true, status: 'loaded' });
	const old = judgeReceipt({ installId: 'inst-1', packageHash: 'old', status: 'loaded', seq: 1, at: 't' }, expect);
	assert.equal(old.ok, false);
	const wrongId = judgeReceipt({ installId: 'inst-2', packageHash: 'abc', status: 'loaded', seq: 1, at: 't' }, expect);
	assert.equal(wrongId.ok, false);
});

test('回执：资产哈希与错误状态', () => {
	const expect = { installId: 'i', packageHash: 'p', assetId: 'tree-1', assetHash: 'h' };
	assert.equal(judgeReceipt({ installId: 'i', packageHash: 'p', asset: { assetId: 'tree-1', contentHash: 'h' }, status: 'ready', seq: 2, at: 't' }, expect).ok, true);
	assert.equal(judgeReceipt({ installId: 'i', packageHash: 'p', asset: { assetId: 'tree-2', contentHash: 'h' }, status: 'ready', seq: 2, at: 't' }, expect).ok, false);
	const failed = judgeReceipt({ installId: 'i', packageHash: 'p', asset: { assetId: 'tree-1', contentHash: 'h' }, status: 'error', error: 'shader compile', seq: 3, at: 't' }, expect);
	assert.deepEqual(failed, { ok: false, reason: 'shader compile' });
});
