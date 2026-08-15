import { useEffect, useRef, useState } from "react";
import { Film } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { generateVideoThumbnail } from "@/lib/video-utils";
import { thumbQueue } from "@/lib/thumb-queue";

/**
 * Lazy-loading video thumbnail.
 * - Prefers a pre-generated image thumbnail.
 * - When missing, shows an immediate lightweight video placeholder and only
 *   generates a real frame after the browser is idle. Never renders a
 *   <video> element in the grid, which was the source of the UI freeze when
 *   many tiles mounted at once.
 */
export function VideoThumb({
  storagePath,
  thumbnailUrl,
  thumbnailPath,
  videoUrl,
  fileName,
  className,
  priority = false,
}: {
  storagePath: string;
  thumbnailUrl?: string | null;
  thumbnailPath?: string | null;
  videoUrl?: string | null;
  fileName?: string;
  className?: string;
  priority?: boolean;
}) {
  const [thumb, setThumb] = useState<string | null>(thumbnailUrl || null);
  const [errored, setErrored] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [inView, setInView] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false);

  useEffect(() => { setThumb(thumbnailUrl || null); setErrored(false); setLoaded(false); }, [thumbnailUrl]);

  useEffect(() => {
    if (!ref.current || inView) return;
    const el = ref.current;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { setInView(true); io.disconnect(); break; }
    }, { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  // If we have a stored thumbnail_path but no url (never signed or url expired),
  // sign it immediately from storage — no need to re-render the video.
  useEffect(() => {
    if (!inView || thumb || !thumbnailPath) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase.storage.from("media").createSignedUrl(thumbnailPath, 60 * 60 * 24 * 30);
      if (cancelled || !data?.signedUrl) return;
      setThumb(data.signedUrl);
      supabase.from("media_assets").update({ thumbnail_url: data.signedUrl }).eq("storage_path", storagePath).then(() => {});
    })();
    return () => { cancelled = true; };
  }, [inView, thumb, thumbnailPath, storagePath]);

  // Re-sign a stale thumbnail URL.
  async function refreshThumb() {
    if (!thumbnailPath) { setErrored(true); return; }
    const { data } = await supabase.storage.from("media").createSignedUrl(thumbnailPath, 60 * 60 * 24 * 30);
    if (data?.signedUrl) {
      setThumb(data.signedUrl);
      supabase.from("media_assets").update({ thumbnail_url: data.signedUrl }).eq("storage_path", storagePath).then(() => {});
    } else {
      setErrored(true);
    }
  }

  // Generate thumbnail on-demand for legacy videos that don't have one yet.
  useEffect(() => {
    if (!inView || thumb || startedRef.current || !videoUrl) return;
    startedRef.current = true;
    let cancelled = false;
    let idleId: number | null = null;
    const timeoutId = window.setTimeout(() => {
      const run = () => thumbQueue.run(async () => {
        if (cancelled) return;
      try {
        const res = await fetch(videoUrl);
        if (!res.ok) throw new Error("fetch");
        const blob = await res.blob();
        if (cancelled) return;
        const thumbBlob = await generateVideoThumbnail(blob);
        const { data: userData } = await supabase.auth.getUser();
        const uid = userData.user?.id;
        if (!uid) throw new Error("auth");
        const tp = `${uid}/thumbs/${crypto.randomUUID()}.jpg`;
        const up = await supabase.storage.from("media").upload(tp, thumbBlob, { contentType: "image/jpeg" });
        if (up.error) throw up.error;
        const { data: signed } = await supabase.storage.from("media").createSignedUrl(tp, 60 * 60 * 24 * 365);
        if (!signed?.signedUrl) throw new Error("sign");
        if (!cancelled) setThumb(signed.signedUrl);
        await supabase.from("media_assets")
          .update({ thumbnail_path: tp, thumbnail_url: signed.signedUrl })
          .eq("storage_path", storagePath);
      } catch {
        // silently keep placeholder
      }
      });

      if ("requestIdleCallback" in window) {
        idleId = window.requestIdleCallback(run, { timeout: 6000 });
      } else {
        run();
      }
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      if (idleId != null && "cancelIdleCallback" in window) window.cancelIdleCallback(idleId);
    };
  }, [inView, thumb, videoUrl, storagePath]);

  return (
    <div ref={ref} className={`relative bg-muted ${className ?? ""}`}>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-muted text-muted-foreground">
        <Film className="h-6 w-6 opacity-45" />
        {fileName && <span className="max-w-[86%] truncate text-[10px] opacity-70">{fileName}</span>}
      </div>
      {thumb && !errored ? (
        <img
          src={thumb}
          alt={fileName ?? ""}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          className={`relative h-full w-full object-cover transition-opacity duration-200 ${loaded ? "opacity-100" : "opacity-0"}`}
          onLoad={() => setLoaded(true)}
          onError={refreshThumb}
        />
      ) : null}
    </div>
  );
}
