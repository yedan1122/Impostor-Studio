# 2.2 纹理解析器

目标只有一个。模型里写的每一条贴图路径，都要在 `siblings` 里找到对应的 `File`。找不到的，要让用户看见是哪一个，并且能手工补。

## 为什么需要单独一层

三种格式给出的路径形态完全不同。

- OBJ 的 `.mtl` 里写 `map_Kd ../tex/bark_diffuse.png`
- FBX 里写 `RelativeFilename: textures\bark.tga`，还常带 `FileName: C:\Users\art\Desktop\Tree\bark.tga`
- glTF 里写 `uri: "bark_diffuse.png"`，可能是百分号编码的 `bark%20diffuse.png`

直接把它们当 URL 用会失败。所以先建索引，再按四级顺序匹配。

## FileMap

```ts
type FileMap = {
	byPath: Map<string, File>;   // "tex/bark.png"
	byName: Map<string, File>;   // "bark.png"
	byStem: Map<string, File[]>; // "bark" -> [bark.png, bark.tga]
};

function normalize(p: string): string {
	return decodeURIComponent(p)
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/^[a-zA-Z]:\//, "")   // Windows 绝对路径去掉盘符
		.toLowerCase();
}
```

`byStem` 存数组，因为同一个 stem 可能有不同扩展名，选哪个由用途决定。

## 解析顺序

给定一条原始引用 `ref`，按顺序尝试，第一个命中即返回。

1. `byPath` 精确命中 `normalize(ref)`
2. 取 `ref` 的最后一段，命中 `byName`
3. 去掉扩展名，命中 `byStem`，命中多个时优先 `.png > .webp > .jpg > .tga`
4. `byName` 的后缀匹配，用 `bark.png` 去匹配 `treetrunk_bark.png`。只在唯一命中时接受，多条命中等用户选

第 4 级是给贴图被重命名过的 FBX 用的。唯一性检查必须有，否则一张 `wood.png` 会绑到所有木材质上。

## 三种格式的入口

**glTF。** 交给 `GLTFLoader` 的 `manager.setURLModifier`，把 `uri` 映射成 object URL。命中不了的原样返回，loader 会报错，但错误里带 uri，正好收进 `missingTextures`。

**OBJ。** `MTLLoader.setMaterialOptions({ normalizeRGB: false })`，并覆盖 `manager.setURLModifier` 做同样的事。`.mtl` 本身也走 FileMap 找。没有 `.mtl` 时用 `OBJLoader` 的默认材质，标一条警告。

**FBX。** `FBXLoader.setResourcePath("")`，再用 `manager.setURLModifier` 接管。FBX 的材质节点里 `RelativeFilename` 与 `FileName` 都要试，先试前者。TGA 要在加载前登记 handler。

```ts
THREE.Loader.Handlers.add(/\.tga$/i, new TGALoader());
```

## 色彩空间

只有一个用途需要色彩空间，就是 baseColor。它按 sRGB 处理。法线、粗糙度、AO 这些贴图即使被解析出来也不进烘焙，不设色彩空间，标为未使用。

烘焙输出的两张图集色彩空间不同。albedo 图集是 sRGB，normal 与 depth 图集是线性。这一点在 [07-bake.md](07-bake.md) 与 [09-runtime.md](09-runtime.md) 各写一次，因为它是最常见的整体偏色来源。

## 缺失与重绑

```ts
interface MissingTexture {
	material: string;
	slot: "baseColor" | "normal" | "roughness" | "ao" | "emissive";
	ref: string;           // 原始字符串，不要规范化后展示
	guess: File | null;    // 第 4 级匹配的候选
}
```

界面按 material 分组列出缺失项，每行一个拖放区。用户把一个文件拖上去，立刻重跑一次该材质的解析，不重新烤。`guess` 有值时给一个"采用"按钮，不自动采用。

占位贴图用 8×8 洋红加黑格，肉眼一眼能看出哪里缺。

## 一个反例，写在这里防止走偏

不要为了"能跑"就跳过解析失败。缺一张 baseColor 会让那个材质烤成白色，而白色树在预览里看起来像过曝，用户会去调曝光，问题被掩盖。缺贴图必须阻断，除非用户在界面上显式勾选"用纯色代替"。
