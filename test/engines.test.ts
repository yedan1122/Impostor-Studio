import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES, assertInstallPath, engineById, statusLabel } from '../src/engines.ts';

test('引擎注册表：每个目标字段齐全且状态合法', () => {
	for (const e of ENGINES) {
		assert.ok(e.id && e.name && e.pipeline, `${e.id} 字段缺失`);
		assert.ok(['verified', 'experimental', 'planned'].includes(e.status));
		assert.ok(Array.isArray(e.steps) && e.steps.length > 0, `${e.id} 没有接入步骤`);
		assert.ok(e.note.length > 0, `${e.id} 缺少说明`);
	}
});

test('只有 Unity URP 声明已有源码，其余不得声称', () => {
	const withSource = ENGINES.filter(e => e.hasSource).map(e => e.id);
	assert.deepEqual(withSource, ['unity-urp']);
});

test('没有任何目标被标成已验证', () => {
	assert.equal(ENGINES.filter(e => e.status === 'verified').length, 0, '没有真实验收就不能标 verified');
});

test('安装路径不含越级分量', () => {
	for (const e of ENGINES) assertInstallPath(e);
	assert.throws(() => assertInstallPath({ ...ENGINES[0], installPath: '../etc' }));
});

test('未知 id 回落到默认目标', () => {
	assert.equal(engineById('nope').id, 'unity-urp');
	assert.equal(statusLabel('planned'), '[PLANNED]');
});
