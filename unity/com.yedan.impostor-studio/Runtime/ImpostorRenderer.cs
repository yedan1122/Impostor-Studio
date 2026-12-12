// 挂在 Prefab 上：把清单里的运行配置喂给材质，不改共享材质本身。
using UnityEngine;

namespace ImpostorStudio
{
    [ExecuteAlways]
    public class ImpostorRenderer : MonoBehaviour
    {
        public TextAsset manifest;
        public Material material;

        static readonly int BlendId = Shader.PropertyToID("_Blend");
        static readonly int CutoutId = Shader.PropertyToID("_Cutout");
        static readonly int ParallaxId = Shader.PropertyToID("_ParallaxSteps");
        static readonly int BoundsId = Shader.PropertyToID("_Bounds");
        static readonly int SilhouetteId = Shader.PropertyToID("_Silhouette");

        ImpostorManifest parsed;

        void OnEnable() => Apply();

        public void Apply()
        {
            if (manifest == null || material == null) return;
            parsed ??= JsonUtility.FromJson<ImpostorManifest>(manifest.text);
            if (parsed == null || !parsed.Validate(out var error))
            {
                Debug.LogError($"[ImpostorStudio] 清单无效：{error}");
                return;
            }

            material.SetFloat(BlendId, parsed.runtime.blend ? 1f : 0f);
            material.SetFloat(CutoutId, parsed.runtime.cutout);
            material.SetFloat(ParallaxId, parsed.runtime.parallaxSteps);
            material.SetVector("_Center", new Vector4(parsed.capture.center[0], parsed.capture.center[1], parsed.capture.center[2], parsed.capture.radius));
        }
    }
}
