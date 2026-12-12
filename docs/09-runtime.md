# 7. 运行时材质

一份 uniform 与 attribute 约定，一份实现。GLSL3 的 `ShaderMaterial`，任何 WebGL2 环境能跑。

TSL 版没做。它需要 WebGPURenderer 与 `MeshStandardNodeMaterial`，等于第二套渲染路径，验收也要第二套。当前这份已经过 IoU 校验，够用。

## 约定

| 名称 | 类型 | 说明 |
|---|---|---|
| `albedo` | sampler2D | 图集 0，sRGB |
| `normalDepth` | sampler2D | 图集 1，线性 |
| `radius` | float | spec.radius |
| `grid` | int | spec.grid |
| `rows` | int | spec.rows |
| `bounds` | float[grid²×4] | packed 拆 16 位，见下 |
| `silhouette` | float[grid²] | 剪影圆 |
| `cutout` | float | 0..1，默认 0.4。烘焙在 0.5 处丢弃，三帧加权后边缘常掉到 0.5 以下，运行时留余量 |
| `blend` | float | 0 最近帧，1 三帧 |
| `parallax` | float | 0 关，1 单步，2 双步。双步是固定点迭代，每轮从 `uv0` 出发，不能累加偏移 |
| `uv` (attribute) | vec2 | `x` 是左右（0/1），`y` 是 `row*2 + top` |

`bounds` 的上传顺序是每 frame 四个 float，`[leftLo, leftHi, rightLo, rightHi]`。

## 顶点阶段做什么

只有一件事必须留在顶点阶段，卡片上的点 `P`。其余全部推到片元。

```glsl
float side = uv.x;
float rowF = floor(uv.y * 0.5);
float top  = uv.y - rowF * 2.0;
float ys   = (rowF + top) / rows;

vec3 rightC = normalize(cross(vec3(0,1,0), d + vec3(1e-4,0,0)));
vec3 upC    = cross(d, rightC);
vec3 P      = rightC * ((x * 2.0 - 1.0) * R) + upC * ((ys * 2.0 - 1.0) * R);
```

`x` 由条带边界算出，见下。加 `1e-4` 是为了相机正上方时 `cross` 不退化。

## 片元阶段做什么

视线、查表、混合、视差全在片元。

```glsl
vec3 v = normalize(cameraPosObj - P);                 // 从卡片点指向相机
vec2 uv0 = projectToFrame(P, v, fk, rk, uk);          // 沿视线滑到 frame k 的平面
vec2 off = vec2(dot(v, rk), dot(v, uk)) / max(dot(v, fk), 0.05);
float depth = texture(normalDepth, atlasUV(cell, uv0)).a;
vec2 uvP = uv0 + off * (0.5 - depth) * float(parallax > 0.0);
```

`projectToFrame` 就是

```glsl
vec3 Pk = P - v * (dot(P, fk) / max(dot(v, fk), 0.05));
vec2 uv = vec2(dot(Pk, rk), dot(Pk, uk)) / (2.0 * R) + 0.5;
```

## 色彩与相机

albedo 图集是 sRGB 纹理，由 GPU 在采样时解码（three 对 UNSIGNED_BYTE + sRGB 使用 SRGB8_ALPHA8）。着色器**不要**再手动 `srgbToLinear`，否则解码两次。输出端仍要 `linearToSrgb`，因为 `ShaderMaterial` 不走 three 的输出编码。

正交相机单独分支：`uOrtho` 为 1 时视线取 uniform `uViewDirObj`（相机朝向在对象空间的方向），不再用 `cameraPosition` 逐点求射线。`onBeforeRender` 里按 `camera.isOrthographicCamera` 自动切换。

## 深度哨兵与 roll

烘焙出的空像素深度标成 **1**，不是 0。0 是球面正面的合法深度，视差会把它当成实体，把背景采样拉进画面。运行时遇到 `depth >= 0.999` 直接退回平面查表。

条带边界按报告 6.4 实现了两个保守界取交集：本行加邻行、按 `sinRoll` 外扩；以及剪影圆在该行高度的弦。`sinRoll > 0.24` 时整行让位给圆界。之前这两个参数传进去了但函数体里没用。

## 六个必踩的坑

**1. `v` 必须逐片元。** 逐顶点算再插值，会在两条宽度不同的条带交界处断裂，树干上出现每 1/8 高的台阶。参考实现的第一版就是死在这里，且只在视差开启后才可见。

**2. mip 用未位移的 uv。** 视差位移在深度边缘跳变，用位移后的 uv 算导数会选到模糊 mip，边缘发糊。

```glsl
vec2 gx = dFdx(uv0) / float(grid);
vec2 gy = dFdy(uv0) / float(grid);
vec4 c = textureGrad(albedo, atlasUV(cell, uvP), gx, gy);
```

**3. 关闭混合时基向量取自 varying。** `blend = 0` 时若在片元里用变量重算 frame 索引，某些编译器会把分支外的值算成 `(0,0)`，图和平面错位。把 `cell` 与 `w` 用 `varying` 传下来。

**4. 高仰角要处理 roll。** 相邻 frame 绕视线轴有相对旋转，行边界失效。两个保守界取交集。

```
行界：本行与上下邻行的并，外扩 0.5 * sinRoll；sinRoll > 0.24 时丢弃
圆界：剪影圆在这一行高度上的弦
结果：max(行界左, 圆界左) .. min(行界右, 圆界右)
```

只绕竖轴的 yaw 不算 roll，那部分已经被投影吃掉了。早期版本把它算进去，某些角度条带会突然撑满全宽。

**5. alpha 按 coverage 加权再归一。**

```glsl
float aA = cA.a * inside(uvA) * w.x;
float alpha = aA + aB + aC;
vec3 rgb = (cA.rgb * aA + cB.rgb * aB + cC.rgb * aC) / max(alpha, 1e-4);
```

直接混 rgb，一帧的透明背景会把另一帧压暗，边缘出灰边。

**6. 法线图集不解 sRGB。** 纹理的 `colorSpace` 必须是 `NoColorSpace`，两张图都 `ClampToEdgeWrapping`，否则相邻 cell 会被线性过滤串味。

## 条带边界的 shader 侧

```glsl
// bounds 每 frame 四项：[leftLo, leftHi, rightLo, rightHi]
uint nibble(int slot, int row) {
	uint lo = uint(bounds[slot * 4 + 0]);
	uint hi = uint(bounds[slot * 4 + 1]);
	return ((lo | (hi << 16u)) >> uint(row * 4)) & 15u;
}
uint nibbleRight(int slot, int row) {
	uint lo = uint(bounds[slot * 4 + 2]);
	uint hi = uint(bounds[slot * 4 + 3]);
	return ((lo | (hi << 16u)) >> uint(row * 4)) & 15u;
}
int slot = int(ijA.y) * grid + int(ijA.x);   // frame 索引，不是 4 倍
int rowI = int(rowF);
uint qL = nibble(slot, rowI);
uint qR = nibbleRight(slot, rowI);
bool empty = (qL == 15u && qR == 0u);
float left = float(qL) / 32.0;
float right = (float(qR) + 17.0) / 32.0;
float x = empty ? 0.5 : mix(left, right, side);
```

`bounds` 是 `uniformArray`，索引必须是常量表达式可求的常量或 uniform，不能在动态循环里随意下标。

## 材质外壳

```ts
const mat = new THREE.MeshStandardNodeMaterial({ roughness: 1, alphaTest: 0.5 });
mat.positionNode = P;
mat.colorNode = vec4(rgb, alpha);
mat.normalNode = normalView;
```

`alphaTest` 用 0.5，与烘焙的 0.3 阈值不同。差值就是烘焙留的安全边，不是笔误。

## 阴影与深度

impostor 写的是平面深度。接受这个限制，就别让它投阴影，或者给它一个简化的代理盒。详见 [15-limits.md](15-limits.md)。
