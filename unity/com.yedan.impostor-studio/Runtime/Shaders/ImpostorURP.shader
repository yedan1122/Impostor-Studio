// 半球八面体 impostor，URP 版。逻辑对齐 web/src/runtime.ts：
//   方向编码 -> 三帧混合 -> 条带裁切 -> 深度视差 -> Alpha 裁切
// 状态：源码已写，未在 Unity 中编译，未做 GPU 验收。
Shader "ImpostorStudio/ImpostorURP"
{
    Properties
    {
        _Albedo ("Albedo + Coverage", 2D) = "white" {}
        _NormalDepth ("Normal + Depth", 2D) = "grey" {}
        _Bounds ("Packed strip bounds (grid*grid*4)", 2D) = "black" {}
        _Silhouette ("Silhouette radius", 2D) = "black" {}
        _Center ("Center.xyz Radius.w", Vector) = (0,0,0,1)
        _Grid ("Grid", Float) = 8
        _Rows ("Rows", Float) = 8
        _Cutout ("Cutout", Range(0,1)) = 0.4
        _Blend ("Blend frames", Range(0,1)) = 1
        _ParallaxSteps ("Parallax steps", Range(0,2)) = 1
        _FullCard ("Diagnostic: full card", Range(0,1)) = 0
    }

    SubShader
    {
        Tags { "RenderType"="TransparentCutout" "Queue"="AlphaTest" "RenderPipeline"="UniversalPipeline" }

        Pass
        {
            Name "ForwardLit"
            Tags { "LightMode"="UniversalForward" }
            Cull Off
            ZWrite On

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_Albedo);       SAMPLER(sampler_Albedo);
            TEXTURE2D(_NormalDepth);  SAMPLER(sampler_NormalDepth);
            TEXTURE2D(_Bounds);       SAMPLER(sampler_Bounds);
            TEXTURE2D(_Silhouette);   SAMPLER(sampler_Silhouette);

            CBUFFER_START(UnityPerMaterial)
                float4 _Center;
                float _Grid;
                float _Rows;
                float _Cutout;
                float _Blend;
                float _ParallaxSteps;
                float _FullCard;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv : TEXCOORD0;
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv : TEXCOORD0;
                float3 positionOS : TEXCOORD1;
                float3 cellA : TEXCOORD2;
                float3 cellB : TEXCOORD3;
                float3 cellC : TEXCOORD4;
                float3 weights : TEXCOORD5;
                float4 uvA : TEXCOORD6;
                float4 uvB : TEXCOORD7;
                float4 uvC : TEXCOORD8;
            };

            // 帧号 -> 方向（与 web 的 frameDirection 同一套数学）
            float3 FrameDir(float2 ij)
            {
                float g1 = _Grid - 1.0;
                float2 e = ij / g1;
                float2 p = float2(e.x + e.y - 1.0, e.x - e.y);
                float3 b = float3(p.x, p.y, 1.0 - abs(p.x) - abs(p.y));
                return normalize(float3(b.x, b.z, -b.y));
            }

            void FrameBasis(float2 ij, out float3 f, out float3 r, out float3 u)
            {
                f = FrameDir(ij);
                r = normalize(cross(float3(0, 1, 0), f));
                u = cross(f, r);
            }

            // 把卡片点沿视线投到某帧平面，取该帧 uv
            float2 ProjectToFrame(float3 P, float3 v, float3 f, float3 r, float3 u, float radius)
            {
                float3 Pk = P - v * (dot(P, f) / max(dot(v, f), 0.05));
                return float2(dot(Pk, r), dot(Pk, u)) / (2.0 * radius) + 0.5;
            }

            float RowNibble(float slot, int row, int side)
            {
                // 每帧 4 个 texel：[leftLo,leftHi,rightLo,rightHi]
                float4 w = _Bounds.Load(int3((int)slot, 0, 0));
                uint lo = side == 0 ? (uint)w.x : (uint)w.z;
                uint hi = side == 0 ? (uint)w.y : (uint)w.w;
                uint word = lo | (hi << 16u);
                return (float)((word >> (uint(row) * 4u)) & 15u);
            }

            Varyings vert(Attributes v)
            {
                Varyings o;
                float3 d = normalize(_WorldSpaceCameraPos - TransformObjectToWorld(_Center.xyz));

                // 半球八面体编码
                float3 b = float3(d.x, -d.z, max(d.y, 0.0));
                float s = abs(b.x) + abs(b.y) + b.z;
                float2 p = b.xy / max(s, 1e-6);
                float2 g = (float2(p.x + p.y, p.x - p.y) * 0.5 + 0.5) * (_Grid - 1.0);

                float g1 = _Grid - 1.0;
                float2 base = clamp(floor(g), 0.0, g1 - 1.0);
                float2 t = clamp(g - base, 0.0, 1.0);
                float2 nearest = clamp(round(g), 0.0, g1);
                bool blending = _Blend > 0.5;

                float2 ijA = blending ? base : nearest;
                float2 ijB = blending ? base + float2(t.x > t.y ? 1 : 0, t.x > t.y ? 0 : 1) : nearest;
                float2 ijC = blending ? base + float2(1, 1) : nearest;
                float3 w = blending
                    ? float3(1.0 - max(t.x, t.y), abs(t.x - t.y), min(t.x, t.y))
                    : float3(1.0, 0.0, 0.0);

                // 卡片朝向相机
                float3 rightC = normalize(cross(float3(0, 1, 0), d + float3(1e-4, 0, 0)));
                float3 upC = cross(d, rightC);

                float side = v.uv.x;
                float rowF = floor(v.uv.y * 0.5);
                float top = v.uv.y - rowF * 2.0;
                float ys = (rowF + top) / _Rows;

                int slotA = (int)ijA.y * (int)_Grid + (int)ijA.x;
                int slotB = (int)ijB.y * (int)_Grid + (int)ijB.x;
                int slotC = (int)ijC.y * (int)_Grid + (int)ijC.x;
                int rowI = (int)rowF;

                float lA = RowNibble(slotA, rowI, 0) / 32.0, rA = (RowNibble(slotA, rowI, 1) + 17.0) / 32.0;
                float lB = RowNibble(slotB, rowI, 0) / 32.0, rB = (RowNibble(slotB, rowI, 1) + 17.0) / 32.0;
                float lC = RowNibble(slotC, rowI, 0) / 32.0, rC = (RowNibble(slotC, rowI, 1) + 17.0) / 32.0;
                float margin = 1.0 / 32.0;
                float xL = min(lA, min(lB, lC)) - margin;
                float xR = max(rA, max(rB, rC)) + margin;
                float xCut = (xL > xR) ? 0.5 : clamp(lerp(xL, xR, side), 0.0, 1.0);
                float x = _FullCard > 0.5 ? side : xCut;

                float3 P = rightC * ((x * 2.0 - 1.0) * _Center.w) + upC * ((ys * 2.0 - 1.0) * _Center.w);

                float3 v3 = normalize(_WorldSpaceCameraPos - TransformObjectToWorld(P));
                float3 fA, rAu, uAu, fB, rBu, uBu, fC, rCu, uCu;
                FrameBasis(ijA, fA, rAu, uAu);
                FrameBasis(ijB, fB, rBu, uBu);
                FrameBasis(ijC, fC, rCu, uCu);

                float2 uvA = ProjectToFrame(P, v3, fA, rAu, uAu, _Center.w);
                float2 uvB = ProjectToFrame(P, v3, fB, rBu, uBu, _Center.w);
                float2 uvC = ProjectToFrame(P, v3, fC, rCu, uCu, _Center.w);

                o.positionCS = TransformObjectToHClip(P);
                o.positionOS = P;
                o.uv = v.uv;
                o.cellA = float3(ijA, w.x);
                o.cellB = float3(ijB, w.y);
                o.cellC = float3(ijC, w.z);
                o.weights = w;
                o.uvA = float4(uvA, 0, 0);
                o.uvB = float4(uvB, 0, 0);
                o.uvC = float4(uvC, 0, 0);
                return o;
            }

            float2 AtlasUV(float2 cell, float2 q)
            {
                return (cell + clamp(q, 0.002, 0.998)) / _Grid;
            }

            half4 frag(Varyings i) : SV_Target
            {
                float3 v = normalize(_WorldSpaceCameraPos - TransformObjectToWorld(i.positionOS));
                float3 fA, rA, uA, fB, rB, uB, fC, rC, uC;
                FrameBasis(i.cellA.xy, fA, rA, uA);
                FrameBasis(i.cellB.xy, fB, rB, uB);
                FrameBasis(i.cellC.xy, fC, rC, uC);

                float2 uvA = i.uvA.xy, uvB = i.uvB.xy, uvC = i.uvC.xy;

                if (_ParallaxSteps > 0.5)
                {
                    // 固定点迭代：每轮从 uv0 出发，不累加偏移
                    float2 offA = float2(dot(v, rA), dot(v, uA)) / max(dot(v, fA), 0.05);
                    float2 offB = float2(dot(v, rB), dot(v, uB)) / max(dot(v, fB), 0.05);
                    float2 offC = float2(dot(v, rC), dot(v, uC)) / max(dot(v, fC), 0.05);
                    for (int step = 0; step < 2; step++)
                    {
                        if (step > 0 && _ParallaxSteps < 1.5) break;
                        float dA = SAMPLE_TEXTURE2D(_NormalDepth, sampler_NormalDepth, AtlasUV(i.cellA.xy, uvA)).a;
                        float dB = SAMPLE_TEXTURE2D(_NormalDepth, sampler_NormalDepth, AtlasUV(i.cellB.xy, uvB)).a;
                        float dC = SAMPLE_TEXTURE2D(_NormalDepth, sampler_NormalDepth, AtlasUV(i.cellC.xy, uvC)).a;
                        dA = dA < 0.999 ? dA : 0.5;
                        dB = dB < 0.999 ? dB : 0.5;
                        dC = dC < 0.999 ? dC : 0.5;
                        uvA = i.uvA.xy + offA * (0.5 - dA);
                        uvB = i.uvB.xy + offB * (0.5 - dB);
                        uvC = i.uvC.xy + offC * (0.5 - dC);
                    }
                }

                float4 cA = SAMPLE_TEXTURE2D(_Albedo, sampler_Albedo, AtlasUV(i.cellA.xy, uvA));
                float4 cB = SAMPLE_TEXTURE2D(_Albedo, sampler_Albedo, AtlasUV(i.cellB.xy, uvB));
                float4 cC = SAMPLE_TEXTURE2D(_Albedo, sampler_Albedo, AtlasUV(i.cellC.xy, uvC));

                float aA = cA.a * i.cellA.z;
                float aB = cB.a * i.cellB.z;
                float aC = cC.a * i.cellC.z;
                float alpha = aA + aB + aC;
                clip(alpha - _Cutout);

                float3 rgb = (cA.rgb * aA + cB.rgb * aB + cC.rgb * aC) / max(alpha, 1e-4);
                return half4(rgb, 1);
            }
            ENDHLSL
        }

        // DepthOnly / ShadowCaster：首版不提供。
        // 卡片写的是平面深度，直接拿去投阴影会得到错误轮廓；计划 §8.4 要求先明确禁用而不是假装支持。
        // 需要时补深度预通道与阴影 pass，两处都必须复用同一套裁切。
    }
}
