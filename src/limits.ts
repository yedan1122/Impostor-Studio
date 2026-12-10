// 预算检查：把 docs/14-budget.md 的三条规则写成代码。
export type BudgetLevel = 'allow' | 'warn' | 'reject';

export interface BudgetVerdict {
	level: BudgetLevel;
	atlasPx: number;
	bakeBytes: number;
	finalBytes: number;
	midBytes: number;
	reason?: string;
}

const MB = 1024 * 1024;

export function checkBudget(grid: number, cellPx: number): BudgetVerdict {
	const atlasPx = grid * cellPx;
	const px = atlasPx * atlasPx;
	const bakeBytes = px * 16; // count:2 × 16F
	const finalBytes = px * 8; // 两张 RGBA8
	const midBytes = px * 32; // 两张 Float32 回读

	let level: BudgetLevel = 'allow';
	let reason = '';

	if (finalBytes > 320 * MB) {
		level = 'reject';
		reason = `最终图集 ${(finalBytes / MB).toFixed(0)} MB，超过 320 MB`;
	} else if (bakeBytes > 512 * MB) {
		level = 'reject';
		reason = `烘焙目标 ${(bakeBytes / MB).toFixed(0)} MB，超过 512 MB`;
	} else if (bakeBytes > 128 * MB || midBytes > 512 * MB) {
		level = 'warn';
		reason = `烘焙目标 ${(bakeBytes / MB).toFixed(0)} MB，需要警告或分块回读`;
	}

	return { level, atlasPx, bakeBytes, finalBytes, midBytes, reason };
}
