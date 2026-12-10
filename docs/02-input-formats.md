# 2.1 输入层，格式矩阵

## 输入契约

一次转换的输入是一个 bundle，不是单个文件。

```ts
interface SourceBundle {
	root: File;            // .glb / .gltf / .obj / .fbx
	siblings: File[];      // 同目录或同一次拖入的所有其它文件，含贴图、.mtl、.bin
}
```

拖入一个文件夹时，`root` 取唯一的主模型文件，其余进 `siblings`。拖入多个模型时进队列，一次烤一个。选择主模型的规则按顺序：显式点击的那一个、扩展名在 `glb > gltf > fbx > obj` 里的最高优先、文件最大的那个。

## 格式矩阵

| 格式 | 加载器 | 版本边界 | 内嵌贴图 | 必需数据 | 已知失败 |
|---|---|---|---|---|---|
| GLB | `GLTFLoader` | glTF 2.0 | 支持，走 GLB 的 buffer | `POSITION`、`TEXCOORD_0`、`material.pbrMetallicRoughness` | Draco 压缩需 `DRACOLoader`，KTX2 需 `KTX2Loader`，缺插件时加载抛错 |
| glTF | `GLTFLoader` | glTF 2.0 | 部分，纹理可外链 | 同上，外加 `.bin` 与贴图在 `siblings` 里 | 外链路径区分大小写，`uri` 带百分号编码 |
| OBJ | `OBJLoader` + `MTLLoader` | 文本，无版本号 | 不支持 | `v`、`f`、`vt`；`.mtl` 可选 | 无 `vt` 时没有 uv，只能烤纯色；`.mtl` 缺失时材质全白 |
| FBX | `FBXLoader` | ASCII >= 7.0，二进制 >= 6400 | **不支持**，内嵌媒体不会被解出 | `LayerElementUV`、`Objects/Geometry` | 二进制 6100 及以下直接报版本错误；内嵌贴图请求会 404 |

三条来自源码与官方文档的硬边界。

1. FBX 二进制低于 6400 会失败。只报一个版本错误，不尝试降级解析。
2. FBX 的内嵌媒体不解。纹理路径被当作相对 URL 去取，取不到就是 404。所以 FBX 必须配 sidecar 贴图目录。
3. TGA 要登记 handler，否则 MTL 与 FBX 里的 TGA 引用一律拿不到。r186 已经删掉 `Loader.Handlers`，写法是 `new THREE.LoadingManager().addHandler(/\.tga$/i, new TGALoader())`。写成老写法会在 FBX 加载时抛 `Cannot read properties of undefined (reading 'add')`，报错位置离真因很远。

## 我们从每种格式里只取七样东西

| 取什么 | 用途 | 缺了怎么办 |
|---|---|---|
| 三角面几何（世界空间顶点、索引） | 烘焙渲染 | 致命，报错退出 |
| 法线（或由几何重算） | 烘焙 pass 的法线通道 | 用 `computeVertexNormals` 重算，记一条警告 |
| uv0 | 采样 baseColor | 缺则退化成材质纯色，记警告 |
| baseColor 贴图引用 | 无光照 albedo | 用 `material.color` |
| 顶点色 | 乘进 albedo | 忽略 |
| 材质 opacity 与 alphaMode | 决定烘焙是否写连续 alpha | 默认 OPAQUE，写 alpha=1 |
| 变换层级 | 求 capture sphere 与最终摆放 | 恒等矩阵 |

法线、粗糙度、金属度、AO、自发光这些贴图都不参与烘焙。impostor 的照明在运行时用几何法线算，烘焙只需要 albedo 与覆盖率。这类贴图仍然要能被解析器找到，否则用户会以为丢文件了，只是不进 albedo pass，在 UI 里标为"已识别，未使用"。

## 贴图白名单

只收四种。其余一律显式拒绝，不允许静默失败。

| 扩展名 | 解码 | 说明 |
|---|---|---|
| `.png` | 浏览器原生 | 默认格式，无损 |
| `.jpg` / `.jpeg` | 浏览器原生 | 有损，色带会进 albedo |
| `.webp` | 浏览器原生 | 只在已是无损来源时用 |
| `.tga` | `TGALoader` | 必须先登记 handler，FBX 与旧 MTL 里常见 |

拒绝的两种，各有明确文案。

| 扩展名 | 文案 |
|---|---|
| `.dds` | "DDS 不支持。请转成 PNG 或 TGA，或者在导出时勾上嵌入贴图。" |
| `.ktx2` / `.basis` | "压缩纹理不支持。请提供原始 PNG 或 TGA。" |

DDS 单独列一条，因为它在 Cursor 这类的工程里出现频率不低，而且是压缩格式，直接丢给 `TextureLoader` 会得到一张黑图，界面上看起来像材质丢失。静默失败比报错贵。

## 不解压的模型格式

DAE、USDZ、3DS、STL 直接拒绝。每条给一句可执行的文案。

| 扩展名 | 文案 |
|---|---|
| `.dae` | "Collada 不支持。请在 Blender 里另存为 GLB 或 OBJ。" |
| `.usdz` | "USDZ 不支持。请导出 GLB。" |
| `.3ds` | "3DS 不支持。请导出 OBJ 或 FBX 7.4。" |
| `.stl` | "STL 没有 uv 也没有颜色，烤出来是纯色剪影。请提供带贴图的 OBJ、FBX 或 GLB。" |

STL 单独解释一句，因为它的拒绝理由和其它三个不同。其它三个是"没做"，STL 是"做了也没用"。

## 拒绝的条件

先检查再进管线，避免烤到一半失败。

- 顶点数超过 200 万
- 三角面超过 400 万
- capture sphere 半径与 bbox 对角线之比超过 50，说明模型里有离群点
- `siblings` 里没有任何贴图且模型无材质色
- root 扩展名不在白名单

每条都对应一个具体报错文案，见 [04-failure-modes.md](04-failure-modes.md)。
