# 6. 后处理

输入是两张 16F 的 MRT 图，输出是两张 8 位图集加一份 spec。顺序不能改。

```
readback → un-premultiply → dilate(color) → fill(depth) → strips → silhouette → pack
```

全部在 worker 里做，用 `ImageData` 与 `Float32Array`。8×256 的两张图集是 2048² × 4 通道，约 67 MB 的中间缓冲，一次性分配，不要每帧新建。

## 6.1 un-premultiply

正交渲染出来的边缘像素是预乘过的。不除回来，边缘会发黑，膨胀时黑边会被抹到轮廓外。

```ts
const a = clamp(pixels[i + 3], 0, 1);
if (a > 0.004) {
	pixels[i] /= a; pixels[i + 1] /= a; pixels[i + 2] /= a;
} else {
	pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
}
```

阈值 0.004 而不是 0，避免除出 NaN。

## 6.2 膨胀

只膨胀颜色，不碰 alpha。做法是 jump-flood 距离变换，得到每个空像素到最近实心像素的偏移，然后取该实心像素的颜色。

两个半径分开配。

| 参数 | 默认 | 作用 |
|---|---|---|
| `dilateColorPx` | 16 | 颜色外扩，防 mipmap 与各向异性过滤拉进黑边 |
| `dilateDepthPx` | 40 | 深度外扩，防视差查表在轮廓外读到 0。24 实测不够，50° 仰角的 IoU 会掉 |

深度要扩得比颜色远，因为视差位移会把查表点推到轮廓外最多约 `off * 0.5` 个 uv，而 `off` 在掠射角可以到 0.5 以上。

## 6.3 填充深度

渲染出的空像素深度是 0（清屏色），直接用会让视差查表飞到球外。规则是把空像素的深度填成最近实心像素的深度，用 6.2 的 jump-flood 结果直接取。

有两个"看起来更聪明"的做法，都别用。

- 用 coverage 加权偏移。看起来更安全，实际上抵消大半收益。参考实现测过，IoU 从 0.944 掉回接近 0.823 的水平。
- 往球心方向填固定值 0.5。叶片前缘会凹进去，树干会鼓出来，比不填更糟。

## 6.3b 按格隔离

`dilate` 与 `fillDepth` 都接收 `grid`，跨格借用一律跳过。整张图集一起跑时，邻视角的颜色和深度会渗进当前帧，视差随后把它放大成假面片。单元测试用 2×2 格的 8×8 图钉住这条。

## 6.4 条带边界

对每个 frame 的每一行，找 alpha 超过 `stripAlpha = 0.3` 的最左与最右列。

数值例子。cell 宽 256，某行第一个超过阈值的列是 10，最后一个是 201。

```
qmin = floor(10 / 256 * 32) = 1            → left  = 1/32  = 0.03125
qmax = ceil((201 + 1) / 256 * 32) = 26     → store = 26-17 = 9 → right = 26/32 = 0.8125
```

左边界向下取整，右边界向上取整，条带只会宽不会窄。

空行的处理，以及那个必须存在的冲突修正。

```ts
if (noCols) { qmin = 15; qmax = 0; }              // 空行标记
else {
	if (qmin === 15 && qmax === 0) qmin = 14;      // 一个真实的窄条带被误读成标记
}
```

第二条不能省。右下角的窄条带会算出 `(15, 0)`，和空行标记撞车，运行时会把整行折叠成中线，模型右下角缺一块。

## 6.5 剪影圆

```ts
let r = 0;
for each opaque pixel (u, v) in frame:
	r = max(r, hypot(u - 0.5, v - 0.5));
```

存成 frame uv 单位，只在 `roll` 分支用。参考资产的值约 0.5039，略大于 0.5 属于正常，说明轮廓贴到了 cell 边缘。

## 6.6 打包

| 输出 | 通道 | 编码 | 色彩空间 |
|---|---|---|---|
| `albedo_alpha.webp` | RGB | 线性值做 sRGB 编码 | sRGB |
| 同上 | A | 覆盖率原值 | 线性 |
| `normal_depth.webp` | RGB | `n*0.5+0.5` | 线性，不解码 |
| 同上 | A | `(Z-R)/2R`，已填充 | 线性 |

压缩只用无损。`canvas.toBlob('image/webp', 1)` 在 Chromium 里仍然是有损编码（推断，基于 Chromium 的 WebP 编码器实现），法线会被改动，条带边界逐帧抖动。要用 libwebp 的 wasm 版本，参数 `lossless=1, exact=1`。`exact` 保透明像素的颜色，那是 6.2 特意填进去的。

退路是 PNG，体积大约三倍，但绝对无损。

## 6.7 验收

拿参考资产的 alpha 图集跑一遍 6.4，解出的 64 帧 `packed` 与 `impostorData.json` 逐 nibble 完全相同。这一条已经在本机验证过，详见 [13-verify.md](13-verify.md)。
