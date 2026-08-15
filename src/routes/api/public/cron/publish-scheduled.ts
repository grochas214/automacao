import { createFileRoute } from "@tanstack/react-router";

// Cron endpoint — called every minute by pg_cron.
// Fetches posts scheduled_at <= now() AND status='scheduled', publishes each,
// and records success/error per post.

export const Route = createFileRoute("/api/public/cron/publish-scheduled")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env.SUPABASE_PUBLISHABLE_KEY;
        const provided = request.headers.get("apikey") ?? request.headers.get("x-supabase-key");
        if (!expected || provided !== expected) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { processScheduledPostTick, markPostFailed } = await import("@/lib/publish.server");

        const nowIso = new Date().toISOString();
        const publishingCutoff = new Date(Date.now() - 60_000).toISOString();

        // Primeiro continua os posts que já estão em processamento.
        // Só depois inicia novos agendados. Para reduzir bloqueios do Instagram,
        // iniciamos no máximo 1 novo Reel por tick global do cron.
        const { data: duePublishing, error: publishingError } = await supabaseAdmin
          .from("scheduled_posts")
          .select("id, ig_account_id")
          .eq("status", "publishing")
          .lt("updated_at", publishingCutoff)
          .order("scheduled_at", { ascending: true })
          .limit(10);

        if (publishingError) {
          return new Response(JSON.stringify({ error: publishingError.message }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }

        const { data: dueScheduled, error: scheduledError } = await supabaseAdmin
          .from("scheduled_posts")
          .select("id, ig_account_id")
          .eq("status", "scheduled")
          .lte("scheduled_at", nowIso)
          .order("scheduled_at", { ascending: true })
          .limit(20);

        if (scheduledError) {
          return new Response(JSON.stringify({ error: scheduledError.message }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }

        const results: Array<{ id: string; ok: boolean; status?: string; error?: string }> = [];
        for (const p of duePublishing ?? []) {
          try {
            const r = await processScheduledPostTick(p.id);
            results.push({ id: p.id, ok: true, status: r.status });
          } catch (e) {
            const msg = e instanceof Error ? e.message : "erro";
            await markPostFailed(p.id, msg);
            results.push({ id: p.id, ok: false, error: msg });
          }
        }

        const { data: activePublishing } = await supabaseAdmin
          .from("scheduled_posts")
          .select("ig_account_id")
          .eq("status", "publishing");

        const lockedAccounts = new Set((activePublishing ?? []).map((p) => p.ig_account_id).filter(Boolean));

        let startedScheduledCount = 0;
        const MAX_NEW_POSTS_PER_TICK = 5;
        for (const p of dueScheduled ?? []) {
          if (startedScheduledCount >= MAX_NEW_POSTS_PER_TICK) {
            results.push({ id: p.id, ok: true, status: "aguardando próximo minuto seguro" });
            continue;
          }
          if (lockedAccounts.has(p.ig_account_id)) {
            results.push({ id: p.id, ok: true, status: "aguardando a publicação anterior da mesma conta" });
            continue;
          }

          lockedAccounts.add(p.ig_account_id);
          startedScheduledCount++;
          try {
            const r = await processScheduledPostTick(p.id);
            results.push({ id: p.id, ok: true, status: r.status });
          } catch (e) {
            const msg = e instanceof Error ? e.message : "erro";
            await markPostFailed(p.id, msg);
            results.push({ id: p.id, ok: false, error: msg });
          }
        }

        return new Response(JSON.stringify({ processed: results.length, results }), {
          headers: { "content-type": "application/json" },
        });
      },
    },
  },
});
