# 5. 烘焙管线

`grid²` 次渲染，写进两张图集。每帧两个颜色附件，一次 MRT pass 完成。

## 渲染目标

```ts
const size = grid * cellPx;
const rt = new THREE.WebGLRenderTarget(size, size, {
	count: 2,                 // MRT，r186 的 RenderTarget 支持
	type: THREE.FloatType,     // 实现用 32F：readRenderTargetPixels 直接进 Float32Array，省掉半精度解码。16F 也够，体积一半
	format: THREE.RGBAFormat,
	depthBuffer: true,
	generateMipmaps: false,
	wrapS: THREE.ClampToEdgeWrapping,
	wrapT: THREE.ClampToEdgeWrapping,
});
```

不用 8 位，因为深度通道要存 `(Z-R)/2R`，8 位只有 255 级，压到 2048 像素宽的卡片上会出现台阶。降到 8 位放到打包阶段做，那时已经做完深度填充。

32F 的代价是显存翻倍。2048² 的两个附件是 134 MB，8×512 就是 537 MB，进 [14-budget.md](14-budget.md) 的警告区。真要省，换 16F 加一次半精度解码即可。

## 两个附件写什么

| 附件 | RGB | A |
|---|---|---|
| 0 | 线性 albedo，无光照 | 覆盖率 0..1，连续，不 discard |
| 1 | 对象空间法线 `n*0.5+0.5` | 线性深度 `(Z-R)/2R` |

线性 albedo 指线性光。sRGB 编码留到打包阶段，对 albedo 图集做一次 gamma 编码，法线图集保持线性。这样中间过程不丢精度，也不会因为两边色彩空间不同而在合成时出错。

## 相机

每帧一台正交相机，朝向由 `frameDirection(i, j)` 给出。

```ts
const d = frameDirection(i, j);
const right = new THREE.Vector3(0, 1, 0).cross(d).normalize();
const up = d.clone().cross(right);           // 注意顺序，反了整个图集会镜像

camera.up.copy(up);
camera.position.copy(center).addScaledVector(d, 2 * radius);
camera.lookAt(center);
camera.left = -radius; camera.right = radius;
camera.top = radius;   camera.bottom = -radius;
camera.near = radius * 0.5;
camera.far = radius * 3.5;
camera.updateProjectionMatrix();
```

`ortho` 的边长是 `2R`，视锥覆盖 `[R, 3R]` 的距离范围。球心在 `2R` 处，对应深度 `0.5`。

## 面片着色器

不用 `MeshStandardMaterial`。要的是无光照，所以直接给一个最小的材质。

```glsl
// 顶点阶段，GLSL 3
out vec2 vUv;
out vec3 vNormalObj;
out float vViewZ;

void main() {
	vUv = uv;
	vNormalObj = normal;                       // attribute 本身就在对象空间
	vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
	vViewZ = -viewPos.z;                       // 沿视轴的距离，正值
	gl_Position = projectionMatrix * viewPos;
}
```

```glsl
// 片段阶段，GLSL 3，WebGL2。两个附件用显式 location
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outNormalDepth;

in vec2 vUv;
in vec3 vNormalObj;      // 对象空间法线，顶点阶段直接传
in float vViewZ;         // 顶点到相机的距离

uniform sampler2D map;
uniform vec3 color;
uniform float opacity;
uniform float radius;

void main() {
	vec4 c = texture(map, vUv) * vec4(color, opacity);
	outAlbedo = vec4(c.rgb, c.a);                                  // 不 discard，alpha 连续
	outNormalDepth = vec4(normalize(vNormalObj) * 0.5 + 0.5,        // 已是对象空间
		(vViewZ - radius) / (2.0 * radius));
}
```

三条必须遵守的规则。

1. **只丢弃永远不会显示的片元。** 烘焙没有混合，透明片元照样写深度，于是一片叶卡会挡住后面所有叶卡。实测代价很大，叶卡密集的树覆盖率会从 22% 掉到 19%，再关掉前面的透明片就掉到 5%。
   规则是 `discard` 当 `alpha < max(material.alphaTest, 0.5)`。0.5 是运行时的 alphaTest，低于它的像素无论如何都不会出现在屏幕上。介于 0.5 与 1 之间的 alpha 要保留连续值，条带边界与三帧混合都靠它。
   参考实现的烘焙阈值 0.3 只用来算条带，不用来剪像素，这一点不要搞混。
2. **不加光照。** 加一点环境光都会让 albedo 带上方向性，转起来像贴了假阴影。
3. **不改金属度。** 参考实现要在烘焙前把 Metallic 改成 0，因为 EEVEE 的 Diffuse Color 通道对金属是黑的。我们自己写 unlit pass，没这个问题。金属的 albedo 就是它的 baseColor。

## 法线与深度

法线要对象空间，因为运行时按对象空间重建帧基。最省事的做法是顶点阶段直接传 `normal` attribute，它本来就在对象空间，不用做任何矩阵逆变换。绕一圈做世界空间再转回来，只会引入多余的误差，还得处理非等比缩放。

`z` 是顶点到相机的距离，取 view 空间 `-position.z`，不要用 `gl_FragCoord.z`。`gl_FragCoord.z` 是非线性的，映射到 `(Z-R)/2R` 需要自己反推，容易错，而且 near/far 一改就漂。

## 写 cell

一次 `setRenderTarget`，64 次 viewport 切换，不要每帧新建 target。

```ts
renderer.setRenderTarget(rt);
renderer.setScissorTest(true);
for (let j = 0; j < grid; j++) {
	for (let i = 0; i < grid; i++) {
		const x = i * cellPx;
		const y = (grid - 1 - j) * cellPx;   // 图像行号从上往下，j 从下往上
		renderer.setViewport(x, y, cellPx, cellPx);
		renderer.setScissor(x, y, cellPx, cellPx);
		renderer.setClearColor(0x000000, 0);
		renderer.clear(true, true, true);
		placeCamera(i, j);
		renderer.render(root, camera);
	}
}
```

`clear` 必须在 `setScissor` 之后，否则会把整张图集清掉，只剩最后一格。这是最常复现的一个 bug。

## 成本

每帧的着色像素是 `cellPx²`，一共 `grid²` 次。8×256 是 64 × 65536 = 419 万片元，一次烤在毫秒到几百毫秒量级（推断，取决于模型与设备）。16×512 是 256 × 262144 = 6710 万，就该进 worker 了。

## 验收

烤一个纯色立方体，检查三件事。六面颜色一致、四条边在 cell 里居中、深度通道在正面的值约为 `0.5 - 半边长/(2R)`。这一步在 M0 之前跑，用来确认相机与编码没写反。
