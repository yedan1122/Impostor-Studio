// .impostor 清单的 C# 镜像。字段名必须与 JSON 完全一致（JsonUtility 区分大小写）。
using System;

namespace ImpostorStudio
{
    [Serializable]
    public class ImpostorManifest
    {
        public int schemaVersion;
        public int algorithmVersion;
        public string adapterVersion;
        public Identity identity;
        public Direction direction;
        public Atlas atlas;
        public Strips strips;
        public Channels channels;
        public Capture capture;
        public RuntimeConfig runtime;

        [Serializable] public class Identity { public string assetId; public string sourceName; public string contentHash; }
        [Serializable] public class Direction { public string domain; public int grid; public string rowMajorFloor; }
        [Serializable] public class Atlas { public int cellPx; public int size; public string albedo; public string normalDepth; }
        [Serializable] public class Strips { public int rows; public int packedWords; public int bitsPerRow; public int[] emptyRow; }
        [Serializable] public class Channels { public string albedo; public string coverage; public string normal; public string depth; public float invalidDepth; }
        [Serializable] public class Capture { public string axis; public string unit; public float[] center; public float radius; }
        [Serializable] public class RuntimeConfig { public bool blend; public float cutout; public int parallaxSteps; public bool mips; }

        public bool Validate(out string error)
        {
            if (schemaVersion != 1) { error = $"schemaVersion {schemaVersion} 不受支持"; return false; }
            if (direction == null || direction.domain != "hemi-octahedral") { error = "direction.domain 必须是 hemi-octahedral"; return false; }
            if (direction.grid < 2 || direction.grid > 16) { error = "grid 超出范围"; return false; }
            if (strips == null || strips.rows < 1 || strips.rows > 8) { error = "rows 必须是 1..8"; return false; }
            if (atlas == null || atlas.cellPx * direction.grid != atlas.size) { error = "atlas.size 与 grid×cellPx 不一致"; return false; }
            if (capture == null || capture.axis != "y-up") { error = "capture.axis 必须是 y-up"; return false; }
            error = null;
            return true;
        }
    }
}
