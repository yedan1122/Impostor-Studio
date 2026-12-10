// 无头验收入口。固定参数，只关心数值，不关心显示。
import { runBake } from './run.ts';

declare global {
	interface Window { __runGolden: (url: string) => Promise<unknown> }
}

window.__runGolden = async (url: string) => {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`拉不到 ${url}：${res.status}`);
	const buffer = await res.arrayBuffer();
	const r = await runBake(buffer, { unitScaleMode: 'off', grid: 8, cellPx: 256, rows: 8, capturePadding: 1.0 });
	return {
		grid: r.spec.grid,
		rows: r.spec.rows,
		radius: r.radius,
		center: r.center,
		packed: r.packed,
		silhouette: r.silhouette,
		shares: r.shares,
		height: r.height,
		unitScale: r.unitScale,
	};
};
