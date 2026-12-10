# 1. 术语表

12 个词，其余一律用这 12 个词的组合描述。

| 词 | 定义 | 别用 |
|---|---|---|
| **impostor** | 用一张图代表一个立体模型的渲染物 | billboard（指朝向相机的旧方案时可用） |
| **atlas** | 把 N×N 个视角图拼在一起的一张大图 | 图集、贴图集 |
| **cell** | atlas 里属于某个视角的方块，边长 `cellPx` | 格子、tile |
| **frame** | 一个视角，对应一个 cell。frame 是语义，cell 是它的存放位置 | 帧（会和动画帧混） |
| **strip** | 卡片被横切出的水平条，条数 `rows` | 条带、切片 |
| **silhouette** | 一个 frame 里所有不透明像素的最小外接圆半径，单位是 frame 的 uv | 轮廓半径 |
| **roll** | 相邻 frame 绕视线轴的相对旋转 | 倾斜 |
| **hemi-octahedral** | 上半球的八面体编码，把方向映射到 N×N 网格 | 八面体投影 |
| **capture sphere** | 包住模型的球，半径 `radius`，球心 `center`。所有 frame 都以它为取景范围 | 包围球（包围球指 AABB） |
| **parallax** | 用深度图沿视线修正查表坐标的做法 | 视差贴图（那是另一个技术） |
| **packed bounds** | 每 frame 每行的左右边界，4 bit 一个，存在两个 uint32 里 | 边界数据 |
| **ImpostorSpec** | 本项目的核心数据契约，见 [06-spec.md](06-spec.md) | 配置文件 |

## 两组容易混的概念

**frame 与 cell。** frame 是"从哪个方向拍的"，cell 是"这张照片放在 atlas 的哪个方块"。`frameDirection(i, j)` 返回方向，`cellUV(i, j)` 返回坐标。混用会让 shader 里的索引安全边界失去意义。

**radius 与 silhouette。** `radius` 只有一个，属于 capture sphere，决定卡片边长 `2R`。`silhouette` 有 `grid²` 个，属于单个 frame，只在处理 roll 时用。

## 轴约定

文档里所有坐标都是 three.js 约定的 y-up、右手系、-z 为前。烘焙在 y-up 下进行，不做 z-up 中转。参考实现是 z-up 烘焙后转一次，我们省掉这一步，代价是 `frameDirection` 的公式要按 y-up 写，见 [06-spec.md](06-spec.md)。
