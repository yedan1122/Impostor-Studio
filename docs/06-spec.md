# 4. ImpostorSpec 数据契约

一份 JSON，决定运行时的一切。看到这一节就应该能独立写出解码器。

```json
{
  "version": 1,
  "grid": 8,
  "rows": 8,
  "radius": 3.721,
  "center": [-0.039, 3.39, 0.064],
  "packed": [[2843189228, 914911778], "... 共 64 项"],
  "silhouette": [0.5039, "共 64 项"],
  "atlas": { "cellPx": 256, "albedo": "albedo_alpha.webp", "normalDepth": "normal_depth.webp" },
  "parallaxSteps": 1,
  "source": { "format": "fbx", "unitScale": 0.1352, "unitScaleMode": "auto" }
}
```

| 字段 | 类型 | 含义 |
|---|---|---|
| `version` | int | 契约版本，当前 1。运行时读不懂就拒绝加载 |
| `grid` | int | 每边 frame 数，`grid²` 个 frame |
| `rows` | int | 条带行数，卡片顶点数 `rows × 4` |
| `radius` | float | capture sphere 半径，卡片边长 `2R` |
| `center` | [x,y,z] | capture sphere 球心，卡片位置 |
| `packed` | `[int, int][]` | 长度 `grid²`，每个 frame 两个 32 位无符号整数 |
| `silhouette` | float[] | 长度 `grid²`，frame uv 单位的剪影圆半径 |
| `atlas` | object | 图集文件名与 cell 像素数 |
| `parallaxSteps` | 0..2 | 运行时推荐步数，0 表示该资产不需要视差材质 |
| `source` | object | 排障信息，运行时不读 |

## frame 索引与方向

`packed[k]` 的 `k = j * grid + i`。`i` 是列，`j` 是行，都从 0 起，`j = 0` 是图像底部那一排。

`frameDirection(i, j)` 返回从球心指向该 frame 相机的单位向量，y-up。

```ts
function frameDirection(i: number, j: number) {
	const ex = (i / (grid - 1)) * 2 - 1;
	const ey = (j / (grid - 1)) * 2 - 1;
	const px = (ex + ey) / 2;
	const py = (ex - ey) / 2;
	return new THREE.Vector3(px, 1 - Math.abs(px) - Math.abs(py), -py).normalize();
}
```

它的反函数就是 shader 里的编码。两者必须成对，改一个必须改另一个，[13-verify.md](13-verify.md) 有往返测试。

```glsl
// d 是对象空间里从球心指向相机的单位向量（y-up）
vec3 b = vec3(d.x, -d.z, max(d.y, 0.0));
vec2 p = b.xy / (abs(b.x) + abs(b.y) + b.z);
vec2 grid = (vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5) * float(grid - 1);
```

地平线以下的方向钳到地平线，因为只烤了上半球。

## 图集布局

cell `(i, j)` 在图像里的像素范围，左上角为原点。

```
x0 = i * cellPx
y0 = (grid - 1 - j) * cellPx
```

减一是因为图像行号从上往下增，而 `j` 从下往上增。写错这一处，整个模型会上下翻转，而且预览里看起来只是"贴图反了"，很容易误判成 UV 问题。

## packed 编码

每个 frame 两个 32 位字。第一个存 8 行左边界，第二个存 8 行右边界，每行 4 bit，行号 `r` 占 bit `4r` 到 `4r+3`。

| 值 | 左边界 | 右边界 |
|---|---|---|
| 原始 nibble `q` | `0 .. 15` | `0 .. 15` |
| 解码值 | `q / 32` | `(q + 17) / 32` |
| 范围 | `0.000 .. 0.469` | `0.531 .. 1.000` |

精度是 1/32 而不是 1/16，靠的是把 16 个值劈成左右两半。剪影总在画面中部穿过（相机对准球心），所以左边界一定落在左半，右边界一定落在右半。

`(left, right) = (15, 0)` 是空行标记，这一行没有不透明像素。`right` 的 `q = 0` 是保留值，真正贴着中线的右边界存 1。

生成时的取整规则，左边界向下取整，右边界向上取整，保证条带永远不窄于真实轮廓。

```ts
const q = (word: number, row: number) => (word >>> (row * 4)) & 15;
const left = q(packed[k][0], row) / 32;
const right = (q(packed[k][1], row) + 17) / 32;
const empty = q(packed[k][0], row) === 15 && q(packed[k][1], row) === 0;
```

## 为什么传 16 位两半

`uniformArray` 是 float32，只能精确表示 2²⁴ 以内的整数。`packed` 用了全部 32 位，直接传会丢低位。所以上传时拆成 `[lo, hi]` 两半，shader 里拼回去。

```ts
const halves = packed.flatMap(([left, right]) => [
	left & 0xffff, left >>> 16, right & 0xffff, right >>> 16,
]);
```

shader 侧见 [09-runtime.md](09-runtime.md)。

## 版本策略

`version` 只增不减。加字段不升版本，改字段语义升版本。运行时不认识高版本直接拒绝，不做尽力而为的解析，因为错一位就是整个模型崩形。
