// .impostor 清单：网页与引擎之间唯一的交接文件。
// 引擎导入器只认这份清单 + 两张图集，不猜网页状态。
import type { ImpostorSpec } from './spec.ts';

export const SCHEMA_VERSION = 1;
export const ALGORITHM_VERSION = 1;
export const ADAPTER_VERSION = '0.1.0';

export interface ImpostorManifest {
	schemaVersion: number;
	algorithmVersion: number;
	adapterVersion: string;
	identity: { assetId: string; sourceName: string; contentHash: string };
	direction: { domain: 'hemi-octahedral'; grid: number; rowMajorFloor: 'j*grid+i' };
	atlas: { cellPx: number; size: number; albedo: string; normalDepth: string };
	strips: { rows: number; packedWords: 2; bitsPerRow: 4; emptyRow: [number, number] };
	channels: { albedo: 'srgb'; coverage: 'alpha'; normal: 'rgb-n*0.5+0.5'; depth: '(Z-R)/2R'; invalidDepth: 1 };
	capture: { axis: 'y-up'; unit: 'capture-space'; center: [number, number, number]; radius: number };
	runtime: { blend: boolean; cutout: number; parallaxSteps: 0 | 1 | 2; mips: boolean };
}

/** 内容哈希：只用于判断"是不是同一份资产"，不追求密码学强度。 */
export function hashBytes(bytes: Uint8Array): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x1000193;
	for (let i = 0; i < bytes.length; i++) {
		h1 = (h1 ^ bytes[i]) * 0x01000193 >>> 0;
		h2 = (h2 + bytes[i] * (i % 251 + 1)) >>> 0;
	}
	return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
}

export function buildManifest(spec: ImpostorSpec, sourceName: string, albedo: Uint8Array, normal: Uint8Array): ImpostorManifest {
	const rt = spec.runtime ?? { blend: true, cutout: 0.4, parallaxSteps: 1, mips: true };
	const hash = hashBytes(albedo) + hashBytes(normal);
	return {
		schemaVersion: SCHEMA_VERSION,
		algorithmVersion: ALGORITHM_VERSION,
		adapterVersion: ADAPTER_VERSION,
		identity: {
			assetId: `${sourceName.replace(/\.[^.]+$/, '')}-${hash.slice(0, 8)}`,
			sourceName,
			contentHash: hash,
		},
		direction: { domain: 'hemi-octahedral', grid: spec.grid, rowMajorFloor: 'j*grid+i' },
		atlas: { cellPx: spec.atlas.cellPx, size: spec.grid * spec.atlas.cellPx, albedo: spec.atlas.albedo, normalDepth: spec.atlas.normalDepth },
		strips: { rows: spec.rows, packedWords: 2, bitsPerRow: 4, emptyRow: [15, 0] },
		channels: { albedo: 'srgb', coverage: 'alpha', normal: 'rgb-n*0.5+0.5', depth: '(Z-R)/2R', invalidDepth: 1 },
		capture: { axis: 'y-up', unit: 'capture-space', center: spec.center, radius: spec.radius },
		runtime: rt,
	};
}
