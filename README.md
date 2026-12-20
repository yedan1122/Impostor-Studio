# Impostor Studio

> 把 3D 模型烘成八面体 impostor 的本地网页工具。

Impostor（视角替身）是一种把模型从许多方向预先拍成图集、运行时用朝向相机的卡片查表的 LOD 技术。Impostor Studio 把这条链路做成浏览器里的一个工作台：拖入 GLB / glTF、OBJ 或 FBX 模型，等 64 个方向烘完，在四种查看模式里检查，再导出图集、数据和可以直接接进引擎的一体包。

**全部在本地运行：不上传、不登录。**

## 特性

- **输入**：GLB / glTF 2.0、OBJ + MTL、FBX；同目录的 `.bin` 和 PNG / JPG / WebP / TGA 贴图。
- **烘焙**：默认 8×8 个正交视角、每帧 256px；输出 `albedo_alpha` 与 `normal_depth` 两张 2048² 图集。
- **运行时**：条带裁剪的朝向卡片、最近帧 / 三帧混合、0–2 步视差、GLSL3（three.js 参考实现）。
- **查看**：网格 / 条带 / 混合 / 视差四档对照，线框、源模型幽灵叠加、完整卡片。
- **检查**：纹理检查器（通道 / 缩放 / 跟随视角）与 06 视角图集缩略图，帮助确认当前帧与图集内容。
- **导出**：`impostor.glb`（内嵌图集 + `extras.impostor`）、`impostor_data.json`、两张 PNG、`impostor.glsl`、`.impostor` 清单与 zip；支持批量队列。
- **引擎**：three.js 参考运行时；`unity/` 里的 Unity URP 源码包状态为 experimental，尚未在 Unity 中编译验收。

## 快速开始

需要 **Node.js 24+**（在 v24.24.0 上验证）和带 WebGL2 的现代浏览器。

```bash
npm install
npm start
```

打开 [http://127.0.0.1:5178/](http://127.0.0.1:5178/)。没有打包步骤：`scripts/serve.mjs` 用 Node 自带的 TypeScript 类型剥离直接提供 `src/*.ts`。

使用流程：

1. 把模型连同同目录的 `.mtl` / `.bin` / 贴图一起拖进页面。
2. 选一个预设，或改参数后点「应用并重烤」。超过预算的组合会在烘焙前被拦下。
3. 用「网格 / 条带 / 混合 / 视差」检查结果；纹理检查器和视角图集缩略图能帮助定位是哪一帧、哪一块。
4. 点「下载」得到 zip；多个模型会进入批量队列。

## 已知限制

- 只取基础颜色（baseColor），没有金属度 / 粗糙度 / 自发光的 PBR 烘焙；只处理静态模型。
- 只烘上半球：地平线以下的方向会钳到地平线帧。
- 三帧混合与视差在硬表面直边上可能出现重影或拉花，默认适合植被与中远景。
- 整张图集生成 mipmap 会跨视角渗透；默认关闭。
- DAE、USDZ、STL 等格式不支持；贴图只收 PNG、JPG、WebP、TGA。

完整的已知限制与下一步见 [docs/15-limits.md](docs/15-limits.md)，输入格式边界见 [docs/02-input-formats.md](docs/02-input-formats.md)。

## 文档与代码

- [开发文档总目录](docs/README.md)：术语、数据契约、烘焙 / 后处理 / 运行时、验证与限制。
- [ImpostorSpec 数据契约](docs/06-spec.md)：运行时只需要 `impostor_data.json` + 两张图集；GLB 的 `extras.impostor` 内嵌完整 spec。
- [验证方法](docs/13-verify.md) 与 [里程碑](docs/16-milestones.md)。

```text
src/        TypeScript 源码（bake、postprocess、runtime、preview、UI）
scripts/    本地服务器、verify 与测量脚本
test/       node:test 单元测试
docs/       开发文档与数据契约
unity/      Unity URP 实验性源码包
index.html  单页入口
```

运行测试：

```bash
npm test
npm run verify:docs
npm run verify:full
```

`npm test` 是纯 Node 的单元测试。`verify:*` 是带无头 Edge 的端到端验收；其中部分脚本使用这台开发机的 Windows Edge 路径与 `C:/Users/yedan/kvy-ref` 参考资产，换机器时先修改脚本里的路径常量。GPU 与 SwiftShader 的耗时不能直接互相比较。

## 许可

[ISC](LICENSE)。
