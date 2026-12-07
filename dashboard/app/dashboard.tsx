"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

// ---------- types ----------

type Sample = {
  t: number;
  cpu: number | null;
  mem: number;
  disk: number;
  busy: number;
  online: number;
  containers: number;
  gate_used: number;
  gate_slots: number;
};
type Segment = { start: number; end: number; state: string; job: string | null };
type Job = { runner: number; name: string; result: string; finished_at: number };
type JobMem = {
  type: string;
  count: number;
  gated: number;
  ws_p50: number;
  ws_max: number;
  anon_p50: number;
  anon_max: number;
  cg_max: number;
  dur_p50: number;
};
type Data = {
  now: number;
  from: number;
  latest: {
    ts: number;
    cpu: number;
    mem_used: number;
    mem_total: number;
    disk_used: number;
    disk_total: number;
    online: number;
    busy: number;
    containers: number;
    gate_used: number;
    gate_slots: number;
  } | null;
  series: Sample[];
  runners: { runner: number; name: string }[];
  current: { runner: number; state: string; job: string | null; mem_ws: number }[];
  timeline: Record<string, Segment[]>;
  hourly: { t: number; succeeded: number; failed: number; canceled: number }[];
  perRunner: { runner: number; succeeded: number; failed: number; canceled: number }[];
  recentJobs: Job[];
  workspace: Record<string, number>[];
  storage: Record<string, number>[];
  jobMem: JobMem[];
  error?: string;
};

const RANGES = ["1h", "3h", "12h", "24h", "7d"] as const;
const GATE_FREE_BYTES = 6 * 1073741824; // free memory the soft gate wants before a heavy job starts (runner-hooks/job-started.sh)
const RUNNER_COLORS = [
  "#3e8ef7", "#3ecf8e", "#f5a524", "#f0505a", "#a07cf7", "#22d3ee",
  "#f472b6", "#a3e635", "#fb923c", "#94a3b8", "#e879f9", "#facc15",
];

// ---------- format ----------

const gb = (b?: number | null, d = 1) => (b == null ? "–" : `${(b / 1073741824).toFixed(d)} GB`);
const pctf = (v?: number | null) => (v == null ? "–" : `${v.toFixed(1)}%`);
const hhmm = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const dur = (ms?: number | null) => {
  if (ms == null) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};
const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

// ---------- small pieces ----------

function Card({
  title,
  hint,
  right,
  children,
  className = "",
}: {
  title?: string;
  hint?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-xl border border-border bg-bg-1 ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-fg">{title}</h2>
            {hint && <p className="mt-0.5 text-[13px] text-fg-3">{hint}</p>}
          </div>
          {right}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

const STATE_STYLE: Record<string, { label: string; dot: string; text: string; bg: string }> = {
  busy: { label: "Busy", dot: "var(--blue)", text: "var(--blue)", bg: "var(--blue-soft)" },
  idle: { label: "Idle", dot: "var(--green)", text: "var(--green)", bg: "var(--green-soft)" },
  offline: { label: "Offline", dot: "var(--red)", text: "var(--red)", bg: "var(--red-soft)" },
  Succeeded: { label: "Succeeded", dot: "var(--green)", text: "var(--green)", bg: "var(--green-soft)" },
  Failed: { label: "Failed", dot: "var(--red)", text: "var(--red)", bg: "var(--red-soft)" },
  Canceled: { label: "Canceled", dot: "var(--fg-3)", text: "var(--fg-2)", bg: "var(--bg-2)" },
};

function Badge({ state }: { state: string }) {
  const s = STATE_STYLE[state] || STATE_STYLE.Canceled;
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ color: s.text, background: s.bg }}
    >
      <span className="size-1.5 rounded-full" style={{ background: s.dot }} />
      {s.label === "Canceled" && state !== "Canceled" ? state : s.label}
    </span>
  );
}

function Spark({ data, k, color, max }: { data: Sample[]; k: keyof Sample; color: string; max?: number }) {
  const id = `g-${String(k)}`;
  return (
    <ResponsiveContainer width="100%" height={44}>
      <AreaChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <YAxis hide domain={[0, max ?? "auto"]} />
        <Area
          type="monotone"
          dataKey={k as string}
          stroke={color}
          strokeWidth={1.5}
          fill={`url(#${id})`}
          isAnimationActive={false}
          connectNulls
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function Stat({
  label,
  value,
  sub,
  data,
  k,
  color,
  max,
}: {
  label: string;
  value: string;
  sub?: string;
  data: Sample[];
  k: keyof Sample;
  color: string;
  max?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-border bg-bg-1 px-4 pt-3.5">
      <span className="text-[13px] text-fg-2">{label}</span>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="tabular text-2xl font-semibold tracking-tight">{value}</span>
        {sub && <span className="tabular truncate text-xs text-fg-3">{sub}</span>}
      </div>
      <div className="-mx-4 mt-1">
        <Spark data={data} k={k} color={color} max={max} />
      </div>
    </div>
  );
}

const axis = {
  stroke: "var(--fg-3)",
  fontSize: 11,
  tickLine: false,
  axisLine: false,
  fontFamily: "var(--font-geist-mono)",
};

function ChartTooltip({
  active,
  payload,
  label,
  fmt,
  names,
}: {
  active?: boolean;
  payload?: { dataKey: string; value: number; color: string; name?: string }[];
  label?: number;
  fmt: (v: number) => string;
  names?: Record<string, string>;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border-strong bg-bg-1 px-3 py-2 text-xs shadow-xl">
      <div className="mb-1 font-mono text-fg-3">{label != null ? hhmm(label) : ""}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="size-2 rounded-sm" style={{ background: p.color }} />
          <span className="text-fg-2">{names?.[p.dataKey] ?? p.name ?? p.dataKey}</span>
          <span className="tabular ml-auto pl-4 font-mono text-fg">{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

// ---------- panels ----------

function RunnerTimeline({ data }: { data: Data }) {
  const [hover, setHover] = useState<{ x: number; y: number; seg: Segment; name: string } | null>(null);
  const span = data.now - data.from;
  const ticks = useMemo(() => {
    const n = 6;
    return Array.from({ length: n + 1 }, (_, i) => data.from + (span * i) / n);
  }, [data.from, span]);
  const color = (s: string) =>
    s === "busy" ? "var(--blue)" : s === "offline" ? "var(--red)" : "var(--idle)";
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div className="space-y-1.5">
        {data.runners.map((r) => {
          const segs = data.timeline[String(r.runner)] || [];
          return (
            <div key={r.runner} className="flex items-center gap-3">
              <span className="w-[4.5rem] shrink-0 whitespace-nowrap font-mono text-xs text-fg-2">runner {r.runner}</span>
              <div className="relative h-5 flex-1 overflow-hidden rounded bg-bg-2">
                {segs.map((s, i) => {
                  const left = Math.max(0, ((s.start - data.from) / span) * 100);
                  const right = Math.min(100, ((Math.max(s.end, s.start + 15_000) - data.from) / span) * 100);
                  if (right <= 0) return null;
                  return (
                    <div
                      key={i}
                      className="absolute top-0 h-full transition-opacity hover:opacity-80"
                      style={{ left: `${left}%`, width: `${Math.max(0.15, right - left)}%`, background: color(s.state) }}
                      onMouseMove={(e) => {
                        const box = (e.currentTarget.closest(".relative.space-y-1\\.5") ||
                          e.currentTarget.parentElement!.parentElement!.parentElement!) as HTMLElement;
                        const rect = box.getBoundingClientRect();
                        setHover({ x: e.clientX - rect.left, y: e.clientY - rect.top, seg: s, name: r.name });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex pl-[76px] font-mono text-[11px] text-fg-3">
        {ticks.map((t, i) => (
          <span key={i} className={`flex-1 first:text-left last:flex-none ${i % 2 ? "invisible sm:visible" : ""}`} style={{ textAlign: "left" }}>
            {hhmm(t)}
          </span>
        ))}
      </div>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 w-max max-w-xs rounded-lg border border-border-strong bg-bg-1 px-3 py-2 text-xs shadow-xl"
          style={{ left: Math.min(hover.x + 12, 9999), top: hover.y + 12 }}
        >
          <div className="mb-1 flex items-center gap-2">
            <Badge state={hover.seg.state} />
            <span className="font-mono text-fg-3">{hover.name}</span>
          </div>
          {hover.seg.job && <div className="text-fg">{hover.seg.job}</div>}
          <div className="mt-0.5 font-mono text-fg-3">
            {hhmm(hover.seg.start)}–{hhmm(hover.seg.end)} · {dur(hover.seg.end - hover.seg.start)}
          </div>
        </div>
      )}
    </div>
  );
}

function CurrentJobs({ data }: { data: Data }) {
  const byRunner = new Map(data.current.map((c) => [c.runner, c]));
  return (
    <div className="-mx-5 -my-5">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-fg-3">
            <th className="w-px whitespace-nowrap px-5 py-2.5 font-normal">Runner</th>
            <th className="w-px px-2 py-2.5 font-normal">State</th>
            <th className="px-2 py-2.5 font-normal">Job</th>
            <th className="w-px whitespace-nowrap px-5 py-2.5 text-right font-normal">Memory</th>
          </tr>
        </thead>
        <tbody>
          {data.runners.map((r) => {
            const c = byRunner.get(r.runner);
            return (
              <tr key={r.runner} className="border-b border-border last:border-0 hover:bg-bg-hover">
                <td className="px-5 py-2 font-mono text-xs text-fg-2">{r.runner}</td>
                <td className="px-2 py-2">{c ? <Badge state={c.state} /> : <span className="text-fg-3">–</span>}</td>
                <td className="max-w-0 truncate px-2 py-2 text-fg">{c?.job || <span className="text-fg-3">–</span>}</td>
                <td className="tabular whitespace-nowrap px-5 py-2 text-right font-mono text-xs text-fg-2">
                  {c?.mem_ws ? gb(c.mem_ws, 2) : "–"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function JobMemTable({ data }: { data: Data }) {
  if (!data.jobMem.length)
    return (
      <p className="text-sm text-fg-3">
        No finished jobs measured yet. Rows appear when a job container exits.
      </p>
    );
  const cell = (v: number | null, warn = false) => (
    <td
      className="tabular px-3 py-2 text-right font-mono text-xs"
      style={{ color: warn && v != null && v > GATE_FREE_BYTES ? "var(--red)" : "var(--fg)" }}
    >
      {gb(v, 2)}
    </td>
  );
  return (
    <div className="-mx-5 -my-5 overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-fg-3">
            <th className="px-5 py-2.5 text-left font-normal">Job type</th>
            <th className="px-3 py-2.5 text-right font-normal">Runs</th>
            <th className="px-3 py-2.5 text-right font-normal">Working set p50</th>
            <th className="px-3 py-2.5 text-right font-normal">Working set max</th>
            <th className="px-3 py-2.5 text-right font-normal">Anon p50</th>
            <th className="px-3 py-2.5 text-right font-normal">Anon max</th>
            <th className="px-3 py-2.5 text-right font-normal">cgroup peak</th>
            <th className="px-5 py-2.5 text-right font-normal">Duration p50</th>
          </tr>
        </thead>
        <tbody>
          {data.jobMem.map((m) => (
            <tr key={m.type} className="border-b border-border last:border-0 hover:bg-bg-hover">
              <td className="px-5 py-2 text-fg">
                {m.type}
                {m.gated > 0 && <span className="ml-2 text-xs text-fg-3">gated</span>}
              </td>
              <td className="tabular px-3 py-2 text-right font-mono text-xs text-fg-2">{m.count}</td>
              {cell(m.ws_p50)}
              {cell(m.ws_max, true)}
              {cell(m.anon_p50)}
              {cell(m.anon_max, true)}
              <td className="tabular px-3 py-2 text-right font-mono text-xs text-fg-3">{gb(m.cg_max, 2)}</td>
              <td className="tabular whitespace-nowrap px-5 py-2 text-right font-mono text-xs text-fg-2">{dur(m.dur_p50)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecentJobs({ data }: { data: Data }) {
  if (!data.recentJobs.length) return <p className="text-sm text-fg-3">No jobs in the last 24 hours.</p>;
  return (
    <ul className="-mx-5 -my-5 divide-y divide-border">
      {data.recentJobs.slice(0, 14).map((j, i) => (
        <li key={i} className="flex items-center gap-3 px-5 py-2.5 hover:bg-bg-hover">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: (STATE_STYLE[j.result] || STATE_STYLE.Canceled).dot }}
          />
          <span className="min-w-0 flex-1 truncate text-sm">{j.name}</span>
          <span className="hidden font-mono text-xs text-fg-3 sm:inline">runner {j.runner}</span>
          <span className="w-16 text-right text-xs text-fg-3">{ago(j.finished_at, data.now)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------- page ----------

export default function Dashboard() {
  const [range, setRange] = useState<(typeof RANGES)[number]>("1h");
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(Date.now());

  useEffect(() => {
    try {
      const r = localStorage.getItem("range");
      if (r && (RANGES as readonly string[]).includes(r)) setRange(r as (typeof RANGES)[number]);
    } catch {}
  }, []);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/dash?range=${range}`, { cache: "no-store" });
        const j = await res.json();
        if (stop) return;
        if (j.error) setErr(j.error);
        else {
          setData(j);
          setErr(null);
        }
      } catch (e) {
        if (!stop) setErr(String(e));
      }
    };
    load();
    const id = setInterval(load, 5000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [range]);

  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const pickRange = (r: (typeof RANGES)[number]) => {
    setRange(r);
    try {
      localStorage.setItem("range", r);
    } catch {}
  };

  const l = data?.latest;
  const total = data?.runners.length || 0;
  const stale = l ? tick - l.ts > 60_000 : true;
  const xTick = (t: number) => hhmm(t);
  const perRunner = useMemo(() => {
    if (!data) return [];
    const m = new Map(data.perRunner.map((p) => [p.runner, p]));
    return data.runners.map((r) => ({
      name: `r${r.runner}`,
      ...(m.get(r.runner) || { succeeded: 0, failed: 0, canceled: 0 }),
    }));
  }, [data]);
  const hourly = useMemo(
    () => (data ? data.hourly.filter((h) => h.t >= Math.min(data.from, data.now - 12 * 3_600_000)) : []),
    [data],
  );
  const totals = useMemo(() => {
    const t = { succeeded: 0, failed: 0, canceled: 0 };
    for (const p of data?.perRunner || []) {
      t.succeeded += p.succeeded;
      t.failed += p.failed;
      t.canceled += p.canceled;
    }
    return t;
  }, [data]);

  return (
    <div className="min-h-screen">
      {/* Top bar */}
      <header className="sticky top-0 z-20 border-b border-border bg-bg/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-3 px-4 sm:px-6">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="text-fg" aria-hidden>
            <rect x="3" y="3" width="18" height="18" rx="4" stroke="currentColor" strokeWidth="2" />
            <path d="M8 15l3-3-3-3M13 15h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-fg-3">/</span>
          <span className="text-sm font-medium">ci-runners</span>
          <span className="hidden rounded-full border border-border px-2 py-0.5 text-xs text-fg-2 sm:inline">
            x70view CI
          </span>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden items-center gap-2 text-xs text-fg-2 md:flex">
              <span className="relative flex size-2">
                {!stale && <span className="absolute inline-flex size-full animate-ping rounded-full bg-green opacity-60" />}
                <span className={`relative inline-flex size-2 rounded-full ${stale ? "bg-amber" : "bg-green"}`} />
              </span>
              {l ? (stale ? `Stale · ${ago(l.ts, tick)}` : `Live · ${ago(l.ts, tick)}`) : "Connecting"}
            </span>
            <div className="flex rounded-lg border border-border bg-bg-1 p-0.5">
              {RANGES.map((r) => (
                <button
                  key={r}
                  onClick={() => pickRange(r)}
                  className={`rounded-md px-2 py-1 font-mono sm:px-2.5 text-xs transition-colors ${
                    r === range ? "bg-bg-hover text-fg shadow-sm" : "text-fg-3 hover:text-fg"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Runners</h1>
            <p className="mt-1 text-sm text-fg-2">
              {total} self-hosted runners on one VM · a heavy job starts when {l?.gate_slots ?? "–"} GB of memory is free,
              the load is below 9 and fewer than 3 test shards run (it waits at most 5 min)
            </p>
            <p className="mt-1 max-w-3xl text-[13px] text-fg-3">
              The {l?.gate_slots ?? "–"} GB is headroom the VM must have free before the next job starts, not what each
              job needs. Most jobs use far less (see Peak memory per job type below); test shards can briefly reach
              about 13 GB. Jobs start at most one every 45 s, so each check sees the memory of the job before it. Test shards
              use little CPU while they set up, so a load check alone lets four start together; at most three run at once,
              because four two-worker shards on 12 vCPU pushed tests past their 60 s timeout. Small
              control jobs (quota check, result, land) skip the check. If memory still runs out, earlyoom stops the
              biggest test process, so one job fails and the VM keeps running.
            </p>
          </div>
          {err && (
            <span className="rounded-md border border-border px-2.5 py-1 text-xs text-red" style={{ background: "var(--red-soft)" }}>
              {err}
            </span>
          )}
        </div>

        {!data ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-[118px] animate-pulse rounded-xl border border-border bg-bg-1" />
            ))}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              <Stat label="Busy runners" value={`${l?.busy ?? 0}`} sub={`of ${total}`} data={data.series} k="busy" color="var(--blue)" max={total} />
              <Stat label="Online runners" value={`${l?.online ?? 0}`} sub={`of ${total}`} data={data.series} k="online" color="var(--green)" max={total} />
              <Stat label="Waiting for memory" value={`${l?.gate_used ?? 0}`} sub={`jobs, need ${l?.gate_slots ?? "–"} GB free`} data={data.series} k="gate_used" color="var(--purple)" />
              <Stat label="Job containers" value={`${l?.containers ?? 0}`} data={data.series} k="containers" color="var(--amber)" />
              <Stat label="CPU" value={pctf(l?.cpu)} sub="12 vCPU" data={data.series} k="cpu" color="var(--blue)" max={100} />
              <Stat label="Memory" value={pctf(l ? (100 * l.mem_used) / l.mem_total : null)} sub={`${gb(l ? l.mem_total - l.mem_used : null)} free`} data={data.series} k="mem" color="var(--amber)" max={100} />
              <Stat label="Disk" value={pctf(l ? (100 * l.disk_used) / l.disk_total : null)} sub={`${gb(l ? l.disk_total - l.disk_used : null, 0)} free`} data={data.series} k="disk" color="var(--green)" max={100} />
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
              <Card
                title="Runner state"
                right={<Legend items={[{ color: "var(--blue)", label: "Busy" }, { color: "var(--idle)", label: "Idle" }, { color: "var(--red)", label: "Offline" }]} />}
              >
                <RunnerTimeline data={data} />
              </Card>
              <Card title="Current job per runner">
                <CurrentJobs data={data} />
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Card
                title="Jobs finished per hour"
                hint="All runners, from the runner logs"
                right={<Legend items={[{ color: "var(--green)", label: "Succeeded" }, { color: "var(--red)", label: "Failed" }, { color: "var(--fg-3)", label: "Canceled" }]} />}
              >
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={hourly} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="t" tickFormatter={xTick} {...axis} minTickGap={24} />
                    <YAxis {...axis} allowDecimals={false} />
                    <Tooltip cursor={{ fill: "var(--bg-hover)" }} content={<ChartTooltip fmt={(v) => String(v)} />} />
                    <Bar dataKey="succeeded" stackId="a" fill="var(--green)" isAnimationActive={false} />
                    <Bar dataKey="failed" stackId="a" fill="var(--red)" isAnimationActive={false} />
                    <Bar dataKey="canceled" stackId="a" fill="var(--fg-3)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </Card>
              <Card
                title="Jobs per runner"
                hint={`In range · ${totals.succeeded} succeeded · ${totals.failed} failed · ${totals.canceled} canceled`}
              >
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={perRunner} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="name" {...axis} interval={0} />
                    <YAxis {...axis} allowDecimals={false} />
                    <Tooltip cursor={{ fill: "var(--bg-hover)" }} content={({ active, payload, label }) =>
                      active && payload?.length ? (
                        <div className="rounded-lg border border-border-strong bg-bg-1 px-3 py-2 text-xs shadow-xl">
                          <div className="mb-1 font-mono text-fg-3">{label}</div>
                          {payload.map((p) => (
                            <div key={String(p.dataKey)} className="flex gap-4">
                              <span className="text-fg-2">{String(p.dataKey)}</span>
                              <span className="ml-auto font-mono">{String(p.value)}</span>
                            </div>
                          ))}
                        </div>
                      ) : null
                    } />
                    <Bar dataKey="succeeded" stackId="a" fill="var(--green)" isAnimationActive={false} />
                    <Bar dataKey="failed" stackId="a" fill="var(--red)" isAnimationActive={false} />
                    <Bar dataKey="canceled" stackId="a" fill="var(--fg-3)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Card
                title="CPU and memory"
                right={<Legend items={[{ color: "var(--blue)", label: "CPU" }, { color: "var(--amber)", label: "Memory" }]} />}
              >
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart data={data.series} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="t" type="number" domain={[data.from, data.now]} tickFormatter={xTick} {...axis} minTickGap={32} />
                    <YAxis domain={[0, 100]} {...axis} tickFormatter={(v) => `${v}%`} />
                    <Tooltip content={<ChartTooltip fmt={(v) => pctf(v)} names={{ cpu: "CPU", mem: "Memory" }} />} />
                    <Line type="monotone" dataKey="cpu" stroke="var(--blue)" strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
                    <Line type="monotone" dataKey="mem" stroke="var(--amber)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </Card>
              <Card
                title="Disk used"
                hint="Root filesystem (workspaces, Docker, cache)"
                right={<Legend items={[{ color: "var(--green)", label: "Used" }]} />}
              >
                <ResponsiveContainer width="100%" height={220}>
                  <AreaChart data={data.series} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="disk" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--green)" stopOpacity={0.25} />
                        <stop offset="100%" stopColor="var(--green)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="t" type="number" domain={[data.from, data.now]} tickFormatter={xTick} {...axis} minTickGap={32} />
                    <YAxis domain={[0, 100]} {...axis} tickFormatter={(v) => `${v}%`} />
                    <Tooltip content={<ChartTooltip fmt={(v) => pctf(v)} names={{ disk: "Disk" }} />} />
                    <Area type="monotone" dataKey="disk" stroke="var(--green)" strokeWidth={1.5} fill="url(#disk)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Card title="Workspace size per runner" hint="du of each runner's _work, every 2 minutes (host timer)">
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart data={data.workspace} margin={{ top: 4, right: 4, left: -8, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="t" type="number" domain={["dataMin", data.now]} tickFormatter={xTick} {...axis} minTickGap={32} />
                    <YAxis {...axis} tickFormatter={(v) => `${Math.round(v / 1073741824)}G`} />
                    <Tooltip content={<ChartTooltip fmt={(v) => gb(v)} names={Object.fromEntries(data.runners.map((r) => [`r${r.runner}`, `runner ${r.runner}`]))} />} />
                    {data.runners.map((r, i) => (
                      <Line key={r.runner} type="monotone" dataKey={`r${r.runner}`} stroke={RUNNER_COLORS[i % RUNNER_COLORS.length]} strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
                <div className="mt-3">
                  <Legend items={data.runners.map((r, i) => ({ color: RUNNER_COLORS[i % RUNNER_COLORS.length], label: `runner ${r.runner}` }))} />
                </div>
              </Card>
              <Card
                title="Cache and Docker size"
                hint="Every 10 minutes"
                right={<Legend items={[{ color: "var(--blue)", label: "CI cache" }, { color: "var(--amber)", label: "Docker" }]} />}
              >
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart data={data.storage} margin={{ top: 4, right: 4, left: -8, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="t" type="number" domain={["dataMin", data.now]} tickFormatter={xTick} {...axis} minTickGap={32} />
                    <YAxis {...axis} tickFormatter={(v) => `${Math.round(v / 1073741824)}G`} />
                    <Tooltip content={<ChartTooltip fmt={(v) => gb(v)} names={{ cache: "CI cache", docker_total: "Docker", docker_images: "Images", docker_build_cache: "Build cache" }} />} />
                    <Line type="stepAfter" dataKey="cache" stroke="var(--blue)" strokeWidth={1.5} dot={{ r: 2 }} isAnimationActive={false} connectNulls />
                    <Line type="stepAfter" dataKey="docker_total" stroke="var(--amber)" strokeWidth={1.5} dot={{ r: 2 }} isAnimationActive={false} connectNulls />
                  </LineChart>
                </ResponsiveContainer>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
              <Card
                title="Peak memory per job type"
                hint={`All measured jobs. Working set excludes reclaimable page cache. Red = more than the ${GATE_FREE_BYTES / 1073741824} GB the gate wants free before a job starts.`}
              >
                <JobMemTable data={data} />
              </Card>
              <Card title="Recent jobs">
                <RecentJobs data={data} />
              </Card>
            </div>
          </>
        )}
        <footer className="pt-2 pb-6 text-xs text-fg-3">Samples every 15 s · kept for 14 days</footer>
      </main>
    </div>
  );
}
