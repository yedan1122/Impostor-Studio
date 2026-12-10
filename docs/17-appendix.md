# 15. 附录

## 参考资产

本文档的数字来自一个公开的 three.js 演示，本地副本在

```
C:\Users\yedan\kvy-ref\
```

| 文件 | 大小 | 用途 |
|---|---|---|
| `CommonTree_1.glb` | 2,607,456 | M0 的输入模型，6265 三角形 |
| `impostorData.json` | 1,972 | ground truth，`radius`、`center`、`packed`、`silhouette` |
| `impostor_albedo_alpha.webp` | 872,754 | 2048² 参考图集 |
| `impostor_normal_depth_dilated.webp` | 2,570,774 | 2048² 参考法线与深度图集 |
| `ImpostorStrips.tsl` | 25,558 | 参考材质，无视差 |
| `ImpostorStripsParallax.tsl` | 33,076 | 参考材质，含视差 |
| `tutorial_v3.txt` | 74,600 | 原文正文，含完整烘焙脚本 |
| `main.ts` 及面板源码 | 约 12 万 | 演示的 UI 与测量工具 |

## 获取方式

演示是一个可运行的 world 页面，资产通过公开接口给出。

```
GET https://api.kvyverse.com/api/worlds/id/octahedral-tree-impostors
GET https://api.kvyverse.com/api/assets/world/<worldId>
GET https://assets.kvyverse.com/<asset.key>
```

拿到 assets 列表后按 `originalName` 挑文件。上面的本地副本就是这么来的。

## 数字出处

| 数字 | 值 | 出处 |
|---|---|---|
| 源模型三角形 | 6265 | 原文 |
| 运行时三角形 | 16 | 原文，8 条 × 2 |
| capture radius | 3.721 | `impostorData.json`，实测读取 |
| capture center | -0.039, 3.39, 0.064 | 同上 |
| 图集尺寸 | 2048 × 2048，8 × 8 帧，每帧 256 px | 实测解码 |
| silhouette 均值 | 约 0.5039 | 实测 |
| 不透明面积占比 | 22.7% | 实测复现，与原文一致 |
| 条带面积占比 | 33.8% | 实测复现，与原文一致 |
| 条带面积与不透明面积之比 | 1.48 倍 | 实测计算 |
| IoU 无深度 | 0.823 | 原文表格 |
| IoU 单步，卡片统一方向 | 0.836 | 原文表格 |
| IoU 单步，逐点视线 | 0.944 | 原文表格 |
| IoU 双步 | 0.954 | 原文表格 |
| 烘焙面元阈值 | 0.3 | 原文脚本 |
| 运行时 alphaTest | 0.5 | 原文材质 |

标注为"实测"的，是在本机用 Python 读 `impostorData.json` 与两张图集算出来的。其余标注原文的，来自演示附带的正文。

## 外部链接

| 主题 | 链接 |
|---|---|
| 八面体 impostor 原始方案 | Ryan Brucks, Octahedral Impostors, 2018, shaderbits.com |
| 更早的 billboard impostor | Wolfire Games, Imposters, 2010 |
| Unity 实现 | MaxRoetzler/IMP |
| URP 移植 | luezpz/URPIMP |
| 源树模型 | Quaternius, Stylized Nature MegaKit，CC0 |
| TSL 语言参考 | three.js wiki, Three.js Shading Language |

## 许可

演示世界标注为 CC BY 4.0，源树模型为 CC0。本文档引用的是数值与算法结构，不复制原文段落。`kvy-ref` 里的副本仅作本地对照用，不随工具分发。工具产出的资产来自用户自己的模型。

## 与原文的术语差异

原文把整体称为 "octahedral impostors"，本文档把编码部分称为 hemi-octahedral，因为只覆盖上半球。其余术语一致。

原文用的是 Cursor 与 Kvyverse 平台的插件机制，本文档一律改写成浏览器内的模块，平台专有的部分不写进来。
