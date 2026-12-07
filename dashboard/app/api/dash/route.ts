import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

const RANGES: Record<string, number> = {
  "1h": 3_600_000,
  "3h": 3 * 3_600_000,
  "12h": 12 * 3_600_000,
  "24h": 24 * 3_600_000,
  "7d": 7 * 24 * 3_600_000,
};

// "Tests 3 of 8" -> "Tests"; matrix shards are one job type for the memory table.
function jobType(name: string) {
  return name.replace(/\s+\d+\s+of\s+\d+$/i, "").trim();
}

function pct(sorted: number[], p: number) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export async function GET(req: NextRequest) {
  const rangeKey = req.nextUrl.searchParams.get("range") || "1h";
  const span = RANGES[rangeKey] ?? RANGES["1h"];
  let db;
  try {
    db = getDb();
  } catch (e) {
    return Response.json({ error: `database not ready: ${e}` }, { status: 503 });
  }
  const now = Date.now();
  const from = now - span;
  const points = 240;
  const step = Math.max(15_000, Math.floor(span / points));

  const latest = db.prepare("SELECT * FROM samples ORDER BY ts DESC LIMIT 1").get() as
    | Record<string, number>
    | undefined;

  const series = db
    .prepare(
      `SELECT (ts / ?) * ? AS t, AVG(cpu) AS cpu,
              AVG(100.0 * mem_used / mem_total) AS mem,
              AVG(100.0 * disk_used / disk_total) AS disk,
              MAX(busy) AS busy, MAX(online) AS online, MAX(containers) AS containers,
              MAX(gate_used) AS gate_used, MAX(gate_slots) AS gate_slots
       FROM samples WHERE ts >= ? GROUP BY t ORDER BY t`,
    )
    .all(step, step, from);

  const names = new Map<number, string>(
    (db.prepare("SELECT runner, name FROM runners").all() as { runner: number; name: string }[]).map(
      (r) => [r.runner, r.name],
    ),
  );

  // Runner state timeline as segments.
  const rs = db
    .prepare(
      "SELECT ts, runner, state, job FROM runner_samples WHERE ts >= ? ORDER BY runner, ts",
    )
    .all(from) as { ts: number; runner: number; state: string; job: string | null }[];
  const timeline: Record<number, { start: number; end: number; state: string; job: string | null }[]> =
    {};
  const GAP = 60_000; // no sample for a minute = collector was down
  for (const s of rs) {
    const segs = (timeline[s.runner] ||= []);
    const last = segs[segs.length - 1];
    if (last && last.state === s.state && last.job === s.job && s.ts - last.end <= GAP) {
      last.end = s.ts;
    } else {
      if (last && s.ts - last.end <= GAP) last.end = s.ts;
      segs.push({ start: s.ts, end: s.ts, state: s.state, job: s.job });
    }
  }

  const lastTs = (db.prepare("SELECT MAX(ts) AS ts FROM runner_samples").get() as { ts: number | null })
    .ts;
  const current = lastTs
    ? (db
        .prepare("SELECT runner, state, job, mem_ws FROM runner_samples WHERE ts = ? ORDER BY runner")
        .all(lastTs) as { runner: number; state: string; job: string | null; mem_ws: number }[])
    : [];

  // Job results (from the runner logs).
  const jobsFrom = Math.min(from, now - 24 * 3_600_000);
  const jobRows = db
    .prepare("SELECT runner, name, result, finished_at FROM jobs WHERE finished_at >= ? ORDER BY finished_at")
    .all(jobsFrom) as { runner: number; name: string; result: string; finished_at: number }[];
  const hourly = new Map<number, { t: number; succeeded: number; failed: number; canceled: number }>();
  for (let t = Math.floor(jobsFrom / 3_600_000) * 3_600_000; t <= now; t += 3_600_000) {
    hourly.set(t, { t, succeeded: 0, failed: 0, canceled: 0 });
  }
  const perRunner = new Map<number, { runner: number; succeeded: number; failed: number; canceled: number }>();
  for (const j of jobRows) {
    const h = hourly.get(Math.floor(j.finished_at / 3_600_000) * 3_600_000);
    const key = j.result === "Succeeded" ? "succeeded" : j.result === "Failed" ? "failed" : "canceled";
    if (h) h[key]++;
    if (j.finished_at >= from) {
      const r = perRunner.get(j.runner) || { runner: j.runner, succeeded: 0, failed: 0, canceled: 0 };
      r[key]++;
      perRunner.set(j.runner, r);
    }
  }
  const recentJobs = jobRows.slice(-30).reverse();

  // Sizes.
  const sizeRows = db
    .prepare("SELECT ts, kind, key, bytes FROM sizes WHERE ts >= ? ORDER BY ts")
    .all(Math.min(from, now - 2 * 3_600_000)) as { ts: number; kind: string; key: string; bytes: number }[];
  const workspace = new Map<number, Record<string, number>>();
  const storage = new Map<number, Record<string, number>>();
  for (const r of sizeRows) {
    if (r.kind === "workspace") {
      const t = Math.round(r.ts / 60_000) * 60_000;
      const row = workspace.get(t) || { t };
      row[`r${r.key}`] = r.bytes;
      workspace.set(t, row);
    } else {
      const t = Math.round(r.ts / 60_000) * 60_000;
      const row = storage.get(t) || { t };
      row[r.kind === "cache" ? "cache" : `docker_${r.key}`] = r.bytes;
      storage.set(t, row);
    }
  }

  // Peak memory per job type, all finished jobs we have.
  const mem = db
    .prepare(
      "SELECT runner, name, started_at, ended_at, peak_ws, peak_anon, peak_cg, gated FROM job_mem WHERE ended_at IS NOT NULL ORDER BY ended_at DESC",
    )
    .all() as {
    runner: number;
    name: string;
    started_at: number;
    ended_at: number;
    peak_ws: number;
    peak_anon: number;
    peak_cg: number;
    gated: number;
  }[];
  const byType = new Map<string, { ws: number[]; anon: number[]; cg: number[]; dur: number[]; gated: number }>();
  for (const m of mem) {
    const k = jobType(m.name);
    const e = byType.get(k) || { ws: [], anon: [], cg: [], dur: [], gated: 0 };
    e.ws.push(m.peak_ws);
    e.anon.push(m.peak_anon);
    e.cg.push(m.peak_cg);
    e.dur.push(m.ended_at - m.started_at);
    e.gated += m.gated;
    byType.set(k, e);
  }
  const jobMem = [...byType.entries()]
    .map(([type, e]) => {
      const s = (a: number[]) => [...a].sort((x, y) => x - y);
      const ws = s(e.ws), anon = s(e.anon), cg = s(e.cg), dur = s(e.dur);
      return {
        type,
        count: ws.length,
        gated: e.gated,
        ws_p50: pct(ws, 50),
        ws_max: ws[ws.length - 1],
        anon_p50: pct(anon, 50),
        anon_max: anon[anon.length - 1],
        cg_max: cg[cg.length - 1],
        dur_p50: pct(dur, 50),
      };
    })
    .sort((a, b) => (b.ws_max ?? 0) - (a.ws_max ?? 0));

  return Response.json({
    now,
    range: rangeKey,
    from,
    step,
    latest: latest ?? null,
    series,
    runners: [...names.entries()].sort((a, b) => a[0] - b[0]).map(([runner, name]) => ({ runner, name })),
    current,
    timeline,
    hourly: [...hourly.values()],
    perRunner: [...perRunner.values()].sort((a, b) => a.runner - b.runner),
    recentJobs,
    workspace: [...workspace.values()],
    storage: [...storage.values()],
    jobMem,
    recentJobMem: mem.slice(0, 20),
  });
}
