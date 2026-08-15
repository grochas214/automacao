// Client-side video utilities: metadata extraction, thumbnail generation,
// and Instagram Reels validation.

export type VideoMeta = {
  width: number;
  height: number;
  duration: number; // seconds
};

export const REEL_LIMITS = {
  minDuration: 3,
  recommendedMaxDuration: 90, // > 90s tem alcance reduzido pelo algoritmo
  hardMaxDuration: 15 * 60,
  maxBytes: 4 * 1024 * 1024 * 1024, // 4GB
  targetAspect: 9 / 16,
  aspectTolerance: 0.05,
  minShortSide: 720,
  idealWidth: 1080,
  idealHeight: 1920,
  allowedMime: ["video/mp4", "video/quicktime"],
  allowedExt: [".mp4", ".mov"],
};

export type ReelWarning = {
  code: "aspect" | "resolution" | "too_short" | "too_long" | "format" | "size";
  severity: "error" | "warning";
  message: string;
};

export function extractVideoMeta(file: File | Blob): Promise<VideoMeta> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    v.playsInline = true;
    v.src = url;
    const cleanup = () => URL.revokeObjectURL(url);
    v.onloadedmetadata = () => {
      const meta = { width: v.videoWidth, height: v.videoHeight, duration: v.duration };
      cleanup();
      resolve(meta);
    };
    v.onerror = () => { cleanup(); reject(new Error("Não foi possível ler o vídeo")); };
  });
}

export function generateVideoThumbnail(file: File | Blob, seekTo = 1): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "auto";
    v.muted = true;
    v.playsInline = true;
    v.crossOrigin = "anonymous";
    v.src = url;
    const cleanup = () => URL.revokeObjectURL(url);
    v.onloadedmetadata = () => {
      const t = Math.min(seekTo, Math.max(0, (v.duration || 1) * 0.1));
      v.currentTime = t;
    };
    v.onseeked = () => {
      try {
        const w = v.videoWidth;
        const h = v.videoHeight;
        if (!w || !h) throw new Error("Frame vazio");
        // Downscale para no máximo 480 no lado maior
        const scale = Math.min(1, 480 / Math.max(w, h));
        const cw = Math.round(w * scale);
        const ch = Math.round(h * scale);
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas indisponível");
        ctx.drawImage(v, 0, 0, cw, ch);
        canvas.toBlob(
          (blob) => {
            cleanup();
            if (blob) resolve(blob);
            else reject(new Error("Falha ao gerar miniatura"));
          },
          "image/jpeg",
          0.72,
        );
      } catch (e) {
        cleanup();
        reject(e instanceof Error ? e : new Error("Falha ao gerar miniatura"));
      }
    };
    v.onerror = () => { cleanup(); reject(new Error("Não foi possível processar o vídeo")); };
  });
}

export function validateReel(
  input: { meta?: VideoMeta | null; mime?: string | null; fileName?: string | null; sizeBytes?: number | null },
): ReelWarning[] {
  const out: ReelWarning[] = [];
  const { meta, mime, fileName, sizeBytes } = input;

  // Formato
  const ext = (fileName ?? "").toLowerCase().slice(fileName?.lastIndexOf(".") ?? 0);
  const mimeOk = mime ? REEL_LIMITS.allowedMime.includes(mime) : false;
  const extOk = REEL_LIMITS.allowedExt.includes(ext);
  if (!mimeOk && !extOk) {
    out.push({ code: "format", severity: "error", message: "Formato inválido: use MP4 ou MOV." });
  }

  // Tamanho
  if (sizeBytes != null && sizeBytes > REEL_LIMITS.maxBytes) {
    out.push({ code: "size", severity: "error", message: "Arquivo acima de 4GB (limite do Instagram)." });
  }

  if (meta) {
    // Duração
    if (meta.duration && meta.duration < REEL_LIMITS.minDuration) {
      out.push({ code: "too_short", severity: "error", message: `Vídeo muito curto (${meta.duration.toFixed(1)}s). Mínimo 3s.` });
    } else if (meta.duration && meta.duration > REEL_LIMITS.recommendedMaxDuration) {
      out.push({
        code: "too_long",
        severity: "warning",
        message: `Vídeo com ${Math.round(meta.duration)}s — recomendado até 90s para melhor alcance.`,
      });
    }

    // Proporção
    if (meta.width && meta.height) {
      const aspect = meta.width / meta.height;
      const diff = Math.abs(aspect - REEL_LIMITS.targetAspect);
      if (diff > REEL_LIMITS.aspectTolerance) {
        const current = simplifyRatio(meta.width, meta.height);
        out.push({
          code: "aspect",
          severity: "warning",
          message: `Proporção ${current} — o ideal para Reels é 9:16 (1080x1920).`,
        });
      }
      // Resolução
      const shortSide = Math.min(meta.width, meta.height);
      if (shortSide < REEL_LIMITS.minShortSide) {
        out.push({
          code: "resolution",
          severity: "warning",
          message: `Resolução baixa (${meta.width}x${meta.height}). Mínimo recomendado 720p.`,
        });
      }
    }
  }

  return out;
}

function simplifyRatio(w: number, h: number): string {
  const g = gcd(w, h);
  return `${w / g}:${h / g}`;
}
function gcd(a: number, b: number): number { return b === 0 ? a : gcd(b, a % b); }
