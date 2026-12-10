# 3. 归一化管线

三种输入走同一条链。差异全部集中在第一步。

```ts
function normalize(bundle: SourceBundle, opts: NormalizeOptions): BakeSubject
```

## 链

```
parse(bundle)            // 唯一的格式分支
  → resolveTextures()    // 见 2.2
  → fitUnitScale()       // 高度缩到 1.0
  → alignAxis()          // 统一 y-up
  → updateWorldMatrix()  // 一次，之后不再动
  → collectSubject()     // 收 mesh、算 capture sphere
  → BakeSubject
```

## BakeSubject

```ts
interface BakeSubject {
	root: THREE.Group;              // 已应用单位与轴的场景根
	meshes: THREE.Mesh[];           // root 里参与烘焙的所有网格
	bbox: THREE.Box3;               // 世界空间
	center: THREE.Vector3;          // bbox 中心
	radius: number;                 // 到最远顶点的距离，乘过 capturePadding
	unitScale: number;              // 施加过的缩放，写进 spec
	unitScaleMode: "auto" | "manual" | "off";
	warnings: string[];
}
```

## 单位

参考模型的 `radius` 是 3.721，`center` 的 y 是 3.39。也就是说它的单位是米，树高约 7.4。换成厘米导出的同一个模型，`radius` 会变成 372.1。spec 里的数字会变，但视觉结果应该一样。

策略是自动适配。计算 bbox 高度，缩放 `1.0 / height`，让模型高度恒等于 1.0。这样 `radius` 落在 0.3 到 0.9 之间，所有阈值、条带宽度、深度编码的数值尺度都稳定。

关闭自动适配时用 `manualUnitScale`，并把 `unitScale` 写进 spec 的 `source` 字段，运行时不需要它，但排障时需要。

## 轴

`alignAxis` 只做三选一。

| 预设 | 变换 | 用在 |
|---|---|---|
| `y-up` | 恒等 | glTF、GLB、three 导出的 OBJ |
| `z-up` | `rotateX(-PI/2)` | Blender 与 3ds Max 的 FBX、OBJ |
| `custom` | 用户给的四元数 | 剩下的一切 |

FBX 不自动判定 z-up。判定规则靠"最长轴是不是垂直"会在一棵横向生长的树上出错，宁可给一个开关让用户点一下。默认 `y-up`，预览里发现躺着就切 `z-up`。

## 不合并几何

参考实现是单 mesh 单材质，所以看不出这个问题。我们的输入会有多材质子网格。

合并几何会丢掉材质分组，结果是整棵树用第一个材质的贴图。正确做法是不合并，保留原层级，在烘焙时把每个 mesh 的材质换成生成的 unlit 材质。烘焙渲染整个 `root`，一次出图。

代价是 draw call 变多。64 帧乘 12 个网格是 768 次 draw，对 200 万顶点以内没问题。真的需要时可合并同材质的网格，按材质分组合并，不跨材质。

## capture sphere

```ts
const box = new THREE.Box3().setFromObject(root);
const center = box.getCenter(new THREE.Vector3());
let radius = 0;
root.traverse(o => {
	if (!o.isMesh) return;
	const pos = o.geometry.attributes.position;
	for (let i = 0; i < pos.count; i++) {
		v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
		radius = Math.max(radius, v.distanceTo(center));
	}
});
radius *= opts.capturePadding;   // 默认 1.0，最高 1.15
```

用最远顶点而不是 bbox 对角线，因为对角线会把空角算进去，卡片白白变大三分之一。

## 顶点数上限与降级

超过 200 万顶点时先做一次去重合并（`BufferGeometryUtils.mergeVertices`），再判断。仍然超限就阻断，报错见 [04-failure-modes.md](04-failure-modes.md)。降采样不做，减面会改轮廓，烤出来的条带和源模型对不上。

## 验收

三种输入用同一个模型（GLB、OBJ、FBX 各导一份）跑完，`radius` 相对差 < 1%，`center` 差 < 1 cm，`meshes.length` 一致。这条进 [13-verify.md](13-verify.md) 的第一层。
