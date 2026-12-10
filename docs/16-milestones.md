# 14. 里程碑

四期。每期都有一条命令能证明它做完了。顺序不能调，先证数据对，再谈产品。

## M0 复烤一致性

做单模型烘焙，`grid=8, cellPx=256, rows=8`，不开混合，不开视差。产出两张图集与 spec。

交付

- 拖入 GLB 就能跑的最简页面
- 输入层只做 GLB
- `scripts/verify-golden.mjs`

验收

```bash
node scripts/verify-golden.mjs --subject C:/Users/yedan/kvy-ref/CommonTree_1.glb
```

`radius` < 1%，`center` < 1 cm，`packed` 量化误差均值 < 0.15，`silhouette` < 2%，面积占比 ±1pp。全绿才算完。

M0 已通过。报告在 `artifacts/golden-report.md`，实测 radius 误差 0.0001，center 0.0004，面积 22.16% 与 33.06%，量化误差均值 0.111。

## M1 运行时

把 spec 变成能看的画面。TSL 与 GLSL 两份材质，四个视图开关。

交付

- `index.html`，本地服务器打开
- 三帧混合
- 单步与双步视差
- 网格剪影对 impostor 剪影的 IoU 脚本（不是 CPU 镜像，直接比渲染结果）

验收

```bash
npm run verify:iou
```

M1 已通过。nearest 0.832、blend3 0.830、parallax 0.922、parallax2 0.939，报告在 `artifacts/iou-report.md`。

双步视差做成了开关（面板里的「视差」下拉），默认单步。逐点视线已实现，`v` 在片元阶段算。

演示截图 `artifacts/demo-mesh.png` 与 `artifacts/demo-parallax.png`。同一相机下网格与 impostor 的屏幕剪影 IoU 约 0.85（按颜色粗测，非 alpha 掩码）。

## M2 参数化与导出

参数面板、预设、GLB 打包、zip 下载。

交付

- 第 8 章的全部参数
- 预算表的拒绝规则
- GLB 导出，`extras.impostor` 完整
- 三种贴图格式输出

验收

```bash
npm run verify:export
```

M2 已通过。GLB 5.78 MB，网格 1 个、顶点 32、`extras.impostor` 与 spec 深度相等、内嵌图集 2 张。预算矩阵七种组合的判定与预期一致，16×512 被拒绝。

参数面板也验过（`npm run verify:params`）：默认 8×256；改到 4×128 后图集变 512px；16×512 被拦下并报现存占用，且不覆盖上一次结果；改回 8×256 恢复。六项全过。面板有 grid、每帧像素、条带数、混合、视差、阈值六项加四个预设。

## M3 输入层与批量

OBJ 与 FBX 全流程、纹理解析器的真实样本回归、批量队列、worker 烘焙。

交付

- 三种格式的等价性测试
- 20 个真实 FBX 路径样本的解析回归
- 图集边长 >= 4096 时自动进 worker
- 批量队列，一次 10 个模型

验收

```bash
npm run verify:formats
```

M3 全部通过，三套证据。

| 项 | 命令 | 实测 |
|---|---|---|
| OBJ 与 GLB 等价 | `npm run verify:formats` | packed 差异 0.00%，radius 差 0.00000 |
| 批量队列 | `npm run verify:queue` | 10/10 完成，半径一致，堆不增长 |
| FBX 真实文件 | `npm run verify:fbx` | stanford-bunny.fbx（8 MB ASCII），radius 0.6177，opaque 9.7%，strips 23.7% |

批量第一版堆增长 1794 MB，因为队列里留了完整 RawBake，每项 166 MB。改成只留 spec 与 8 位图集后通过。

FBX 第一版直接抛 `Cannot read properties of undefined (reading 'add')`，原因是 r186 删了 `Loader.Handlers`，TGA 要挂到 `LoadingManager.addHandler`。

## 排序的理由

M0 只证明"我们的编码和参考实现是同一套"。这条不过，后面所有画质讨论都无意义，因为缺陷会被误当成风格。

M1 才让人看见东西，因为它需要 M0 的数字是对的。M2 与 M3 可以并行，但都不应该在 M0 绿之前开始。

## 不做的事

- 不做云端。全部本地。
- 不做账户。
- 不做 Unity 与 UE 的运行时封装。本期只出 GLB 与两份 shader。
- 不做模型减面、材质编辑、动画。impostor 是静态的。
