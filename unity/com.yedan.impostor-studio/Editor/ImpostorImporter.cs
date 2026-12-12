// .impostor -> 纹理设置 + 材质 + 条带网格 + Prefab。
// 状态：源码已写，未在 Unity 中编译验收。
using System.IO;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;

namespace ImpostorStudio.Editor
{
    [ScriptedImporter(1, "impostor")]
    public class ImpostorImporter : ScriptedImporter
    {
        public override void OnImportAsset(AssetImportContext ctx)
        {
            var text = File.ReadAllText(ctx.assetPath);
            var manifest = JsonUtility.FromJson<ImpostorManifest>(text);
            if (manifest == null || !manifest.Validate(out var error))
            {
                ctx.LogImportError($"[ImpostorStudio] 清单无效：{error}");
                return;
            }

            var dir = Path.GetDirectoryName(ctx.assetPath)?.Replace('\\', '/');

            // 两张图集：albedo 走 sRGB；normalDepth 是线性数据，必须保留 Alpha、不能当归一化法线贴图
            var albedo = LoadTexture(ctx, $"{dir}/{manifest.atlas.albedo}", srgb: true, keepAlpha: true);
            var normalDepth = LoadTexture(ctx, $"{dir}/{manifest.atlas.normalDepth}", srgb: false, keepAlpha: true);

            var material = new Material(Shader.Find("ImpostorStudio/ImpostorURP"));
            material.SetTexture("_Albedo", albedo);
            material.SetTexture("_NormalDepth", normalDepth);
            material.SetFloat("_Grid", manifest.direction.grid);
            material.SetFloat("_Rows", manifest.strips.rows);
            material.SetFloat("_Cutout", manifest.runtime.cutout);
            material.SetFloat("_Blend", manifest.runtime.blend ? 1f : 0f);
            material.SetFloat("_ParallaxSteps", manifest.runtime.parallaxSteps);
            material.SetVector("_Center", new Vector4(
                manifest.capture.center[0], manifest.capture.center[1], manifest.capture.center[2], manifest.capture.radius));

            var bounds = LoadPackedBounds(ctx, dir, manifest);
            var silhouette = LoadSilhouette(ctx, dir, manifest);
            if (bounds != null) material.SetTexture("_Bounds", bounds);
            if (silhouette != null) material.SetTexture("_Silhouette", silhouette);

            var mesh = BuildStripMesh(manifest);

            var go = new GameObject(manifest.identity.assetId);
            var mr = go.AddComponent<MeshRenderer>();
            var mf = go.AddComponent<MeshFilter>();
            mf.sharedMesh = mesh;
            mr.sharedMaterial = material;
            go.transform.position = new Vector3(manifest.capture.center[0], manifest.capture.center[1], manifest.capture.center[2]);
            go.AddComponent<ImpostorRenderer>().manifest = ctx.mainObject as TextAsset ?? AssetDatabase.LoadAssetAtPath<TextAsset>(ctx.assetPath);

            ctx.AddObjectToAsset("prefab", go);
            ctx.AddObjectToAsset("mesh", mesh);
            ctx.AddObjectToAsset("material", material);
            if (albedo != null) ctx.AddObjectToAsset("albedo", albedo);
            if (normalDepth != null) ctx.AddObjectToAsset("normalDepth", normalDepth);
            ctx.SetMainObject(go);
        }

        static Texture2D LoadTexture(AssetImportContext ctx, string path, bool srgb, bool keepAlpha)
        {
            if (!File.Exists(path)) { ctx.LogImportError($"[ImpostorStudio] 缺图集 {path}"); return null; }
            AssetDatabase.ImportAsset(path);
            var importer = AssetImporter.GetAtPath(path) as TextureImporter;
            if (importer != null)
            {
                importer.sRGBTexture = srgb;
                importer.alphaIsTransparency = keepAlpha;
                importer.mipmapEnabled = false;      // 跨格 mip 会把邻视角糊进来
                importer.filterMode = FilterMode.Bilinear;
                importer.wrapMode = TextureWrapMode.Clamp;
                importer.textureCompression = TextureImporterCompression.Uncompressed; // 深度要精度，压缩策略按平台另配
                importer.SaveAndReimport();
            }
            var tex = AssetDatabase.LoadAssetAtPath<Texture2D>(path);
            ctx.DependsOnSourceAsset(path);
            return tex;
        }

        // 条带边界与剪影从清单生成两张 float 纹理；网页侧把它们放在 JSON 里，引擎侧转成纹理给 Shader。
        static Texture2D LoadPackedBounds(AssetImportContext ctx, string dir, ImpostorManifest m)
        {
            var path = $"{dir}/impostor_data.json";
            if (!File.Exists(path)) return null;
            var spec = File.ReadAllText(path);
            var packed = ParsePacked(spec);
            if (packed == null) return null;
            var n = packed.GetLength(0);
            var tex = new Texture2D(n, 1, TextureFormat.RGBAFloat, false, true);
            for (int i = 0; i < n; i++)
            {
                float l = packed[i, 0], r = packed[i, 1];
                tex.SetPixel(i, 0, new Color(l & 0xffff, l >> 16, r & 0xffff, r >> 16));
            }
            tex.Apply();
            return tex;
        }

        static Texture2D LoadSilhouette(AssetImportContext ctx, string dir, ImpostorManifest m)
        {
            var path = $"{dir}/impostor_data.json";
            if (!File.Exists(path)) return null;
            var sil = ParseSilhouette(File.ReadAllText(path));
            if (sil == null) return null;
            var tex = new Texture2D(sil.Length, 1, TextureFormat.RFloat, false, true);
            for (int i = 0; i < sil.Length; i++) tex.SetPixel(i, 0, new Color(sil[i], 0, 0, 0));
            tex.Apply();
            return tex;
        }

        static float[,] ParsePacked(string json)
        {
            // 最小 JSON 读取：只取 "packed": [[a,b],[a,b],...]
            int k = json.IndexOf("\"packed\"");
            if (k < 0) return null;
            var arr = json.Substring(json.IndexOf('[', k)).TrimStart('[').TrimEnd(']');
            var rows = arr.Split("],");
            var result = new float[rows.Length, 2];
            for (int i = 0; i < rows.Length; i++)
            {
                var parts = rows[i].Trim('[', ']', ' ', '\n').Split(',');
                if (parts.Length < 2) continue;
                if (!double.TryParse(parts[0], out var a) || !double.TryParse(parts[1], out var b)) return null;
                result[i, 0] = (float)(uint)a;
                result[i, 1] = (float)(uint)b;
            }
            return result;
        }

        static float[] ParseSilhouette(string json)
        {
            int k = json.IndexOf("\"silhouette\"");
            if (k < 0) return null;
            var arr = json.Substring(json.IndexOf('[', k)).TrimStart('[');
            arr = arr.Substring(0, arr.IndexOf(']'));
            var parts = arr.Split(',');
            var result = new float[parts.Length];
            for (int i = 0; i < parts.Length; i++) float.TryParse(parts[i], out result[i]);
            return result;
        }

        static Mesh BuildStripMesh(ImpostorManifest m)
        {
            int rows = m.strips.rows;
            float r = m.capture.radius;
            var verts = new Vector3[rows * 4];
            var uvs = new Vector2[rows * 4];
            var tris = new int[rows * 6];
            for (int row = 0; row < rows; row++)
            {
                int b = row * 4;
                verts[b + 0] = new Vector3(-r, -r + 2 * r * row / rows, 0);
                verts[b + 1] = new Vector3(r, -r + 2 * r * row / rows, 0);
                verts[b + 2] = new Vector3(r, -r + 2 * r * (row + 1) / rows, 0);
                verts[b + 3] = new Vector3(-r, -r + 2 * r * (row + 1) / rows, 0);
                uvs[b + 0] = new Vector2(0, row * 2);
                uvs[b + 1] = new Vector2(1, row * 2);
                uvs[b + 2] = new Vector2(1, row * 2 + 1);
                uvs[b + 3] = new Vector2(0, row * 2 + 1);
                int t = row * 6;
                tris[t + 0] = b; tris[t + 1] = b + 1; tris[t + 2] = b + 2;
                tris[t + 3] = b; tris[t + 4] = b + 2; tris[t + 5] = b + 3;
            }
            var mesh = new Mesh { name = "impostor_strips" };
            mesh.vertices = verts;
            mesh.uv = uvs;
            mesh.triangles = tris;
            mesh.bounds = new Bounds(Vector3.zero, Vector3.one * r * 3); // 保守包围体，Shader 会重算位置
            return mesh;
        }
    }
}
