// 引擎注册表。网页不猜兼容性：只有真正跑过构建的组合才配叫 verified。
export type EngineStatus = 'verified' | 'experimental' | 'planned';

export interface EngineTarget {
	id: string;
	name: string;
	pipeline: string;
	/** 扩展装在工程里的位置，相对工程根 */
	installPath: string;
	/** 包内是否已有可写入的适配源码 */
	hasSource: boolean;
	status: EngineStatus;
	/** 给用户看的接入说明，纯文本，不假装已经验证 */
	steps: string[];
	note: string;
}

export const ENGINES: EngineTarget[] = [
	{
		id: 'unity-urp',
		name: 'Unity 2022.3 · URP',
		pipeline: 'URP 14',
		installPath: 'Packages/com.yedan.impostor-studio',
		hasSource: true,
		status: 'experimental',
		steps: [
			'选择工程根目录并允许写入',
			'页面把包写进 Packages/com.yedan.impostor-studio',
			'打开 Unity，等待脚本编译',
			'把 .impostor 资产放进工程，导入器会生成材质与 Prefab',
		],
		note: '源码已交付但未在 Unity 中编译验收，因此是实验状态。',
	},
	{
		id: 'unity-builtin',
		name: 'Unity 2022.3 · Built-in',
		pipeline: 'Built-in',
		installPath: 'Packages/com.yedan.impostor-studio',
		hasSource: false,
		status: 'planned',
		steps: ['先按 URP 安装取得导入器与数据', 'Built-in Shader 尚未提供'],
		note: '导入器与网格可用，渲染 pass 需要单独实现。',
	},
	{
		id: 'unreal',
		name: 'Unreal Engine 5',
		pipeline: 'Deferred / Lumen',
		installPath: 'Plugins/ImpostorStudio',
		hasSource: false,
		status: 'planned',
		steps: ['导出契约包', '按 README 里的字段写资源导入与材质', '需要 C++ 模块与 .uplugin，当前仓库未包含'],
		note: '只有契约，没有插件源码。',
	},
	{
		id: 'godot',
		name: 'Godot 4',
		pipeline: 'Forward+',
		installPath: 'addons/impostor_studio',
		hasSource: false,
		status: 'planned',
		steps: ['导出契约包', '把清单与图集放进 addons', 'Shader 与节点需要单独实现'],
		note: '只有契约，没有插件源码。',
	},
	{
		id: 'three-js',
		name: 'three.js（引擎无关）',
		pipeline: 'WebGL2 / WebGPU',
		installPath: '',
		hasSource: false,
		status: 'experimental',
		steps: ['导出资产包', '直接用 impostor.glsl 与 impostor_data.json', '参考本工具的 src/runtime.ts'],
		note: '本项目自身的运行时就是参考实现。',
	},
];

export const DEFAULT_ENGINE = 'unity-urp';

export function engineById(id: string): EngineTarget {
	return ENGINES.find(e => e.id === id) ?? ENGINES[0];
}

export function statusLabel(s: EngineStatus): string {
	return s === 'verified' ? '[VERIFIED]' : s === 'experimental' ? '[EXPERIMENTAL]' : '[PLANNED]';
}

/** 安装路径必须相对工程根且不含越级分量。 */
export function assertInstallPath(target: EngineTarget): void {
	if (!target.installPath) return;
	if (target.installPath.startsWith('/') || target.installPath.includes('..')) {
		throw new Error(`非法安装路径：${target.installPath}`);
	}
}
