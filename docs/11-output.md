# 9. 输出资产包

一次转换产出一个文件夹，同时打一个 zip。默认产物是 GLB 一体包，裸文件永远都有。

```
tree.impostor/
  albedo_alpha.webp          2048 × 2048，8 位，sRGB
  normal_depth.webp          2048 × 2048，8 位，线性
  impostor_data.json         ImpostorSpec，见 4
  impostor.wgsl              运行时材质，WebGPU
  impostor.glsl              运行时材质，WebGL2 片段着色器
  material.tsl.ts            three.js TSL 版本
  demo.html                 单文件预览，双击可开
  tree.impostor.glb          条带网格 + 材质参数 + 内嵌图集 + extras
  README.txt                接入说明
```

## GLB 里放什么

一个 mesh、一个材质、两张内嵌纹理。

| 部分 | 内容 |
|---|---|
| 几何 | `rows × 4` 顶点，`rows × 2` 三角形，attribute 只要 `POSITION` 与 `uv`。`POSITION` 是完整的 `2R × 2R` 卡片，只为视锥剔除与 bbox 正确，实际位置由 shader 重算 |
| 材质 | `MeshStandardNodeMaterial` 或自定义 shader，参数写在 `material.userData.impostor` |
| 纹理 | 两张图集内嵌进 GLB，不引用外部文件 |
| extras | `gltf.extras.impostor` 放**整个** ImpostorSpec，包含 `packed` 与 `silhouette` |
| 节点 | 放在 `center`，不缩放 |

`packed` 必须进 GLB。少了它，模型能显示但条带不裁，片元白花 3 倍。

## 命名规则

| 项 | 规则 | 例 |
|---|---|---|
| 资产目录 | `<源文件名>.impostor` | `tree_01.impostor` |
| 图集 | 固定名，不加前缀 | `albedo_alpha.webp` |
| spec | 固定名 | `impostor_data.json` |
| 材质 | `impostor_<源文件名>` | `impostor_tree_01` |
| 节点 | `impostor_<源文件名>` | `impostor_tree_01` |

固定名是为了让 demo、脚本、CI 都能直接按名找文件。多模型批量导出时靠目录区分，不靠文件名。

## README.txt 模板

```
Impostor Studio 输出

源文件      tree_01.fbx
格式        FBX
三角形      6265
图集        albedo_alpha.webp / normal_depth.webp，8 × 8 帧，每帧 256 px
capture     center [-0.039, 3.39, 0.064]，radius 3.721

接入 three.js
  1. 把 tree_01.impostor.glb 拖进场景
  2. 或者按 demo.html 里的方式手动构建条带几何与材质
  3. 材质参数在 material.userData.impostor，数据在 gltf.extras.impostor

注意
  卡片写的是平面深度，不要用它投阴影。
  图集不要整体生成 mipmap，会跨格渗透。
  法线图集的 colorSpace 必须是 NoColorSpace。
```

## demo.html

单文件，内联 three 与材质。打开就是一个可旋转的模型，四个按钮切换 Mesh、Strips、Blend、Parallax。行数 400 到 600，不做构建。

它同时是验收工具。视觉对照的三张图就用它截，见 [13-verify.md](13-verify.md)。

## 与引擎无关的部分

`impostor_data.json` 加两张图集是完整资产。任何引擎只要能读 JSON、采样两张贴图、写一个顶点与片段着色器，就能用。GLB 与 demo.html 是便利产物，不是必需品。

## 体积

本工具的输出是 PNG，8×256 实测：

| 模型 | albedo+alpha | normal+depth | 合计 | 源文件 | 倍数 |
|---|---|---|---|---|---|
| CommonTree_1.glb | 2697 KB | 2941 KB | 5638 KB | 2546 KB | 2.2× |
| stanford-bunny.fbx | 208 KB | 1704 KB | 1913 KB | 3595 KB | 0.53× |
| cube.obj | 113 KB | 787 KB | 899 KB | 0.3 KB | 巨大 |

结论取决于模型。枝叶稀疏的树立体几何多，烤成图反而更大。曲面密集的模型（兔子、雕刻件）几何顶点多，图集更省。

没法一句话概括。选型时先量一次再决定，别按直觉。

法线图集总是比 albedo 大，因为透明区被深度填满了，压缩率低。

要压体积三条路，都写在 [15-limits.md](15-limits.md) 的下一步里。降到 4 位、把深度拆到单独一张、或者远景把 `grid` 降到 4。
