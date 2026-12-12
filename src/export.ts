// 导出：GLB 一体包（条带网格 + 参数 + 内嵌图集 + extras.impostor）。
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { createStripGeometry } from './runtime.ts';
import type { ImpostorSpec } from './spec.ts';
/**
 * GLTFExporter 只会序列化有图像源的纹理（canvas / ImageBitmap），DataTexture 会在
 * buildNormalMapTextureAsync 里炸掉。导出走 canvas，运行时不走这条路。
 */
function canvasTexture(rgba: Uint8Array, size: number, srgb: boolean): THREE.CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext('2d')!;
	ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), size, size), 0, 0);
	const t = new THREE.CanvasTexture(canvas);
	t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
	t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
	t.minFilter = t.magFilter = THREE.LinearFilter;
	t.generateMipmaps = false;
	t.needsUpdate = true;
	return t;
}

export async function exportGLB(
	spec: ImpostorSpec,
	albedoRgba: Uint8Array,
	normalRgba: Uint8Array,
	size: number,
	albedoName = 'albedo_alpha.png',
	normalName = 'normal_depth.png',
): Promise<Uint8Array> {
	const albedoTex = canvasTexture(albedoRgba, size, true);
	albedoTex.name = albedoName;
	const normalTex = canvasTexture(normalRgba, size, false);
	normalTex.name = normalName;

	const rt = spec.runtime ?? { blend: true, cutout: 0.4, parallaxSteps: 1, mips: true };
	const material = new THREE.MeshStandardMaterial({
		map: albedoTex,
		// 法线/深度图集挂到 normalMap 槽位，只为随 GLB 一起搬走；标准材质不该拿它照明
		normalMap: normalTex,
		alphaTest: rt.cutout,
		roughness: 1,
		metalness: 0,
		name: 'impostor_material',
	});
	// 标准材质不认条带裁切，参数留在 userData 里，运行时按 spec 重建
	// 用资产自身的运行配置，不再硬写 0.5 / 1
	material.userData.impostor = { cutout: rt.cutout, blend: rt.blend ? 1 : 0, parallax: rt.parallaxSteps, mips: rt.mips };

	const mesh = new THREE.Mesh(createStripGeometry(spec.radius, spec.rows), material);
	mesh.name = 'impostor';
	mesh.position.fromArray(spec.center);
	mesh.userData = { impostor: spec };

	const scene = new THREE.Scene();
	scene.name = 'impostor_asset';
	scene.add(mesh);

	const exporter = new GLTFExporter();
	const result = await exporter.parseAsync(scene, { binary: true, onlyVisible: false });
	return new Uint8Array(result as ArrayBuffer);
}
