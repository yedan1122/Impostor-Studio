// Unity 包源码的静态检查。它证明不了能在 Unity 里编译，只证明文件结构、清单字段、
// Shader 属性与导入器引用是一致的。真正的编译与渲染验收要 Unity 在场。
import fs from 'node:fs';
import path from 'node:path';
import { writeReport } from './harness.mjs';

const root = path.join(process.cwd(), 'unity', 'com.yedan.impostor-studio');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

const pkg = JSON.parse(read('package.json'));
const runtimeAsm = JSON.parse(read('Runtime/ImpostorStudio.Runtime.asmdef'));
const editorAsm = JSON.parse(read('Editor/ImpostorStudio.Editor.asmdef'));
const shader = read('Runtime/Shaders/ImpostorURP.shader');
const importer = read('Editor/ImpostorImporter.cs');
const manifestCs = read('Runtime/ImpostorManifest.cs');

const files = ['package.json', 'Runtime/ImpostorStudio.Runtime.asmdef', 'Runtime/ImpostorManifest.cs', 'Runtime/ImpostorRenderer.cs',
	'Runtime/Shaders/ImpostorURP.shader', 'Editor/ImpostorStudio.Editor.asmdef', 'Editor/ImpostorImporter.cs'];

const jsonFields = ['schemaVersion', 'algorithmVersion', 'adapterVersion', 'identity', 'direction', 'atlas', 'strips', 'channels', 'capture', 'runtime'];
const shaderProps = ['_Albedo', '_NormalDepth', '_Bounds', '_Silhouette', '_Grid', '_Rows', '_Cutout', '_Blend', '_ParallaxSteps', '_Center'];

const rows = [
	['包目录文件齐全', files.every(exists), files.filter((f) => !exists(f)).join(',') || '齐全'],
	['package.json 合规', pkg.name === 'com.yedan.impostor-studio' && pkg.unity === '2022.3', `${pkg.name} @ ${pkg.unity}`],
	['asmdef 名字与引用正确', runtimeAsm.name === 'ImpostorStudio.Runtime' && editorAsm.references?.includes('ImpostorStudio.Runtime'), `${runtimeAsm.name} / ${editorAsm.name}`],
	['清单 C# 覆盖全部顶层字段', jsonFields.every((f) => manifestCs.includes(f)), jsonFields.filter((f) => !manifestCs.includes(f)).join(',') || '齐全'],
	['Shader 属性与清单对应', shaderProps.every((p) => shader.includes(p)), shaderProps.filter((p) => !shader.includes(p)).join(',') || '齐全'],
	['Shader 有前向 pass 与 URP 标签', shader.includes('UniversalForward') && shader.includes('RenderPipeline"="UniversalPipeline'), 'ok'],
	['未声明未实现的深度 pass', !/Pass\s*\{[^}]*"LightMode"\s*=\s*"DepthOnly"/s.test(shader), '未声明'],
	['导入器读取运行配置', /runtime\.cutout|_Cutout/.test(importer) && /parallaxSteps/.test(importer), 'ok'],
	['导入器配置线性的 NormalDepth', /srgb: false/.test(importer) && /keepAlpha: true/.test(importer), 'ok'],
];

let failed = 0;
const lines = ['# Unity 包源码静态检查\n', '> 未在 Unity 中编译，也未做 GPU 验收。这一份只证明结构与契约一致。\n', '| 检查 | 实测 | 结果 |', '|---|---|---|'];
for (const [name, ok, actual] of rows) { if (!ok) failed++; lines.push(`| ${name} | ${actual} | ${ok ? 'PASS' : 'FAIL'} |`); }
lines.push(`\n结论 ${failed === 0 ? 'PASS（静态）' : `FAIL（${failed} 项）`}\n`);
writeReport('unity-src-report.md', lines);
console.log(lines.join('\n'));
process.exit(failed === 0 ? 0 : 1);
