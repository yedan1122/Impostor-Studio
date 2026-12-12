// 页面安装器：把 Unity 包写进用户选择的工程目录。
// 网页能做的只有"写入 + 读回校验"，引擎是否加载、是否可渲染要等回执（见 receipt.ts）。
import { hashBytes } from './manifest.ts';

export const PACKAGE_ROOT = 'Packages/com.yedan.impostor-studio';
export const BRIDGE_DIR = 'ImpostorStudioBridge';

/** 安装包内的文件清单。路径相对包根，顺序即写入顺序，package.json 留到最后。 */
export const PACKAGE_FILES = [
	'Runtime/ImpostorStudio.Runtime.asmdef',
	'Runtime/ImpostorManifest.cs',
	'Runtime/ImpostorRenderer.cs',
	'Runtime/Shaders/ImpostorURP.shader',
	'Editor/ImpostorStudio.Editor.asmdef',
	'Editor/ImpostorImporter.cs',
	'package.json',
] as const;

export interface PackageFile { path: string; bytes: Uint8Array }

export function pickerSupported(): boolean {
	return typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function fetchPackage(fetcher: typeof fetch = fetch): Promise<PackageFile[]> {
	const files: PackageFile[] = [];
	for (const rel of PACKAGE_FILES) {
		const res = await fetcher(`/unity/com.yedan.impostor-studio/${rel}`);
		if (!res.ok) throw new Error(`拉不到包文件 ${rel}（${res.status}）`);
		files.push({ path: rel, bytes: new Uint8Array(await res.arrayBuffer()) });
	}
	return files;
}

export function packageHash(files: PackageFile[]): string {
	const parts = files.map(f => `${f.path}:${f.bytes.length}:${hashBytes(f.bytes)}`);
	return hashBytes(new TextEncoder().encode(parts.join('|')));
}

export interface InstallReport {
	installId: string;
	packageHash: string;
	written: string[];
	unchanged: string[];
	conflicts: string[];
}

async function readIfExists(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array | null> {
	try {
		const handle = await dir.getFileHandle(name);
		const file = await handle.getFile();
		return new Uint8Array(await file.arrayBuffer());
	} catch {
		return null;
	}
}

async function ensureDir(root: FileSystemDirectoryHandle, parts: string[]): Promise<FileSystemDirectoryHandle> {
	let dir = root;
	for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
	return dir;
}

/** 写入 → 读回比对 → 最后写完成标记。任何一步失败都不写标记。 */
export async function installInto(root: FileSystemDirectoryHandle, files: PackageFile[], rootPath = PACKAGE_ROOT): Promise<InstallReport> {
	const hash = packageHash(files);
	const report: InstallReport = { installId: `inst-${hash.slice(0, 8)}`, packageHash: hash, written: [], unchanged: [], conflicts: [] };

	for (const file of files) {
		const parts = file.path.split('/');
		const name = parts.pop()!;
		const dir = await ensureDir(root, [rootPath, ...parts].flatMap(p => p.split('/')));
		const existing = await readIfExists(dir, name);
		if (existing) {
			const same = existing.length === file.bytes.length && hashBytes(existing) === hashBytes(file.bytes);
			if (!same) { report.conflicts.push(file.path); continue; }
			report.unchanged.push(file.path);
			continue;
		}
		const handle = await dir.getFileHandle(name, { create: true });
		const writable = await handle.createWritable();
		await writable.write(file.bytes as unknown as BufferSource);
		await writable.close();

		// 读回校验：写成功不等于内容正确
		const back = await readIfExists(dir, name);
		if (!back || hashBytes(back) !== hashBytes(file.bytes)) throw new Error(`写入后校验失败：${file.path}`);
		report.written.push(file.path);
	}

	if (report.conflicts.length) throw Object.assign(new Error(`有 ${report.conflicts.length} 个文件被本地修改过，未覆盖`), { report });

	const bridge = await ensureDir(root, [BRIDGE_DIR]);
	const marker = await bridge.getFileHandle('install.json', { create: true });
	const w = await marker.createWritable();
	await w.write(JSON.stringify({ installId: report.installId, packageHash: hash, files: files.map(f => f.path), at: new Date().toISOString() }, null, 2));
	await w.close();
	return report;
}
