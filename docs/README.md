# Impostor Studio 开发文档

把任意模型烤成八面体 impostor 的网页工具。输入 GLB、glTF、OBJ、FBX 与贴图，输出两张图集、一份 JSON、一份 GLB 一体包。

状态：核心链路已实现并有验证脚本；设计约束与实现记录并存，具体行为以代码和最新验证为准。
适用范围：设计决策、数据契约、验证方法与已知限制。参考数据来自 Kvyverse 的公开演示，见 [17-appendix.md](17-appendix.md)。

## 阅读顺序

| 章 | 文件 | 回答什么 |
|---|---|---|
| 1 | [01-terms.md](01-terms.md) | 术语，12 个词 |
| 2.1 | [02-input-formats.md](02-input-formats.md) | 收哪些格式，各自的版本边界 |
| 2.2 | [03-texture-resolver.md](03-texture-resolver.md) | 贴图怎么找回来 |
| 2.3 | [04-failure-modes.md](04-failure-modes.md) | 每种失败长什么样，怎么处理 |
| 3 | [05-normalize.md](05-normalize.md) | 三种输入怎么收敛成同一条链 |
| 4 | [06-spec.md](06-spec.md) | ImpostorSpec 数据契约 |
| 5 | [07-bake.md](07-bake.md) | 64 次渲染怎么摆相机、怎么出 MRT |
| 6 | [08-postprocess.md](08-postprocess.md) | 去预乘、膨胀、填深度、算条带 |
| 7 | [09-runtime.md](09-runtime.md) | 运行时材质与六个必踩的坑 |
| 8 | [10-params.md](10-params.md) | 参数面板与越界后果 |
| 9 | [11-output.md](11-output.md) | 资产包结构、GLB extras |
| 10 | [12-ui.md](12-ui.md) | 交互流程与错误恢复 |
| 11 | [13-verify.md](13-verify.md) | 三层校验与黄金数据 |
| 12 | [14-budget.md](14-budget.md) | 内存与耗时预算表 |
| 13 | [15-limits.md](15-limits.md) | 已知限制，每条带下一步 |
| 14 | [16-milestones.md](16-milestones.md) | M0 到 M3 |
| 15 | [17-appendix.md](17-appendix.md) | 参考资产、数字出处、外部链接 |
| 16 | [18-selfcheck.md](18-selfcheck.md) | 交付前自检清单 |

专题记录：[茶壶硬表面边缘碎裂诊断与修复计划](teapot-edge-repair-plan.md)（复现证据、根因定位、分阶段修复与回归验收）。

## 已定决策

1. 烘焙后端 WebGL2 加 MRT。运行时出 GLSL3 一份材质。TSL 版没做，原因是它要换 WebGPURenderer，等于第二套渲染路径加第二套验收，收益只是写法更现代。
2. 输出以 GLB 一体包为主，同时出裸图集加 JSON。
3. 运行时以 three.js 的 GLSL3 实现为参考；`unity/` 的 Unity URP 源码包为 experimental（未在 Unity 中编译验收），其他引擎仅导出契约。
4. 输入支持 GLB、glTF、OBJ、FBX；不做 DAE 与 USDZ。
5. 贴图收 png、jpg、webp、tga。DDS 报明确错误，不静默失败。
6. 单位自动适配默认开启，适配到高度 1.0。

## 一句话架构

```
SourceBundle ─▶ normalize ─▶ BakeSubject ─▶ bake(WebGL2 MRT) ─▶ postprocess(worker) ─▶ ImpostorSpec ─▶ pack ─▶ assets
```

左边三格处理输入的差异，右边三格只认 BakeSubject 与 ImpostorSpec。差异不许越过 normalize 这条线。

## 文档级核对

```bash
node scripts/verify-docs.mjs
```

零输出即通过。它检查关键数字一致、章节编号连续、相对链接存在、没有混入不属于本项目的专有名词。
