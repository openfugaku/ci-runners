// Runner dashboard collector.
//
// Runs in the dashboard container. It shares the runners container's PID namespace (compose:
// `pid: service:runners`), mounts the runners volume read-only, and talks to the Docker daemon that
// runs the job containers (the dind service, DOCKER_HOST=tcp://dind:2375). Samples the VM, the runners and the job containers,
// and writes everything to one SQLite database that the Next.js app reads.
//
// Memory per job: cgroup v2 charges page cache to the container, so memory.peak overstates what a
// job really needs (a checkout of many GB raises it even when little RAM is in use). The collector
// therefore keeps three peaks per job:
//   peak_ws    max of memory.current - inactive_file (working set, what `docker stats` shows)
//   peak_anon  max of anon + kernel + shmem (memory that cannot be dropped under pressure)
//   peak_cg    memory.peak (upper bound, includes all page cache)

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const HOST_HOME = process.env.HOST_HOME || "/runners"; // holds actions-runner-N/
const HOST_HOME_REAL = process.env.HOST_HOME_REAL || HOST_HOME; // same dir as the Docker daemon sees it
const HOST_CGROUP = process.env.HOST_CGROUP || "/host/cgroup";
const GATE_DIR = process.env.GATE_DIR || "/gate";
const SIZES_FILE = process.env.SIZES_FILE || "/sizes/sizes.json";
const DISK_PATH = process.env.DISK_PATH || HOST_HOME;
const DOCKER_SOCK = process.env.DOCKER_SOCK || "/var/run/docker.sock";
// DOCKER_HOST=tcp://host:port wins over DOCKER_SOCK.
const DOCKER_TCP = (process.env.DOCKER_HOST || "").match(/^tcp:\/\/([^:/]+):(\d+)/);
const DB_PATH = process.env.DB_PATH || "/data/dash.db";
// Same threshold as runner/hooks/job-started.sh (soft gate: a job starts when this much memory is free).
const GATE_MIN_FREE_MB = Number(process.env.GATE_MIN_FREE_MB || 4096);
const RETAIN_DAYS = Number(process.env.RETAIN_DAYS || 14);

const FAST_MS = 5_000; // memory peaks of running jobs, process scan
const SAMPLE_MS = 15_000; // persisted samples
const BIG_SIZE_MS = 600_000; // docker disk use

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.exec(`
CREATE TABLE IF NOT EXISTS samples (
  ts INTEGER PRIMARY KEY, cpu REAL, mem_used INTEGER, mem_total INTEGER,
  disk_used INTEGER, disk_total INTEGER, online INTEGER, busy INTEGER,
  containers INTEGER, gate_used INTEGER, gate_slots INTEGER);
CREATE TABLE IF NOT EXISTS runner_samples (
  ts INTEGER, runner INTEGER, state TEXT, job TEXT, mem_ws INTEGER,
  PRIMARY KEY (ts, runner));
CREATE TABLE IF NOT EXISTS sizes (
  ts INTEGER, kind TEXT, key TEXT, bytes INTEGER, PRIMARY KEY (ts, kind, key));
CREATE TABLE IF NOT EXISTS jobs (
  runner INTEGER, name TEXT, result TEXT, finished_at INTEGER,
  PRIMARY KEY (runner, finished_at, name));
CREATE TABLE IF NOT EXISTS job_mem (
  worker_log TEXT PRIMARY KEY, runner INTEGER, name TEXT, started_at INTEGER,
  ended_at INTEGER, peak_ws INTEGER, peak_anon INTEGER, peak_cg INTEGER,
  containers INTEGER, gated INTEGER);
CREATE TABLE IF NOT EXISTS runners (
  runner INTEGER PRIMARY KEY, name TEXT);
`);

const log = (...a) => console.log(new Date().toISOString(), "collector:", ...a);

// ---------- helpers ----------

const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

function parseKV(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split("\n")) {
    const [k, v] = line.trim().split(/\s+/);
    if (k) out[k.replace(/:$/, "")] = Number(v);
  }
  return out;
}

function dockerGet(apiPath, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      DOCKER_TCP
        ? { host: DOCKER_TCP[1], port: Number(DOCKER_TCP[2]), path: apiPath, timeout: timeoutMs }
        : { socketPath: DOCKER_SOCK, path: apiPath, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("docker api timeout")));
    req.on("error", reject);
  });
}

// ---------- runners ----------

function listRunners() {
  let dirs = [];
  try {
    dirs = fs.readdirSync(HOST_HOME).filter((d) => /^actions-runner-\d+$/.test(d));
  } catch {}
  return dirs
    .map((d) => {
      const n = Number(d.split("-").pop());
      let name = `runner ${n}`;
      const raw = readText(path.join(HOST_HOME, d, ".runner"));
      if (raw) {
        try {
          name = JSON.parse(raw.replace(/^\uFEFF/, "")).agentName || name;
        } catch {}
      }
      return { n, dir: d, name };
    })
    .sort((a, b) => a.n - b.n);
}

// Map runner number -> { listener: bool, worker: bool } from the host process table.
function scanProcesses() {
  const out = new Map();
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {}
  for (const pid of pids) {
    const cmd = readText(`/proc/${pid}/cmdline`);
    if (!cmd) continue;
    const m = cmd.match(/actions-runner-(\d+)\/bin\/Runner\.(Listener|Worker)/);
    if (!m) continue;
    const n = Number(m[1]);
    const e = out.get(n) || { listener: false, worker: false };
    if (m[2] === "Listener") e.listener = true;
    else e.worker = true;
    out.set(n, e);
  }
  return out;
}

const workerLogCache = new Map(); // file -> { name }

function newestWorkerLog(runnerDir) {
  const diag = path.join(HOST_HOME, runnerDir, "_diag");
  let files = [];
  try {
    files = fs.readdirSync(diag).filter((f) => /^Worker_.*\.log$/.test(f));
  } catch {
    return null;
  }
  if (!files.length) return null;
  files.sort(); // names hold a UTC timestamp
  return path.join(diag, files[files.length - 1]);
}

function workerLogTime(file) {
  const m = path.basename(file).match(/Worker_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-utc/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

function jobNameOf(file) {
  const c = workerLogCache.get(file);
  if (c && c.name) return c.name;
  const text = readText(file);
  const m = text && text.match(/"jobDisplayName":\s*"((?:[^"\\]|\\.)*)"/);
  const name = m ? JSON.parse(`"${m[1]}"`) : null;
  workerLogCache.set(file, { name });
  if (workerLogCache.size > 500) workerLogCache.delete(workerLogCache.keys().next().value);
  return name;
}

// ---------- job results from Runner_*.log ----------

const runnerLogOffsets = new Map(); // file -> byte offset
const insertJob = db.prepare(
  "INSERT OR IGNORE INTO jobs (runner, name, result, finished_at) VALUES (?, ?, ?, ?)",
);
const RESULT_RE =
  /WRITE LINE: (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})Z: Job (.+) completed with result: (\w+)/g;

function scanRunnerLogs(runners) {
  for (const r of runners) {
    const diag = path.join(HOST_HOME, r.dir, "_diag");
    let files = [];
    try {
      files = fs.readdirSync(diag).filter((f) => /^Runner_.*\.log$/.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      const p = path.join(diag, f);
      let size;
      try {
        size = fs.statSync(p).size;
      } catch {
        continue;
      }
      const from = runnerLogOffsets.get(p) || 0;
      if (size <= from) {
        if (size < from) runnerLogOffsets.set(p, 0);
        continue;
      }
      const fd = fs.openSync(p, "r");
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      fs.closeSync(fd);
      const text = buf.toString("utf8");
      // Only consume up to the last full line.
      const lastNl = text.lastIndexOf("\n");
      if (lastNl < 0) continue;
      runnerLogOffsets.set(p, from + Buffer.byteLength(text.slice(0, lastNl + 1)));
      const tx = db.transaction(() => {
        for (const m of text.slice(0, lastNl + 1).matchAll(RESULT_RE)) {
          insertJob.run(r.n, m[2], m[3], Date.parse(m[1].replace(" ", "T") + "Z"));
        }
      });
      tx();
    }
  }
}

// ---------- containers and memory ----------

// Job containers run inside dind, whose cgroups this container cannot see, so ask the Docker API.
async function containerMem(id) {
  const local = cgroupMem(id);
  if (local) return local;
  try {
    const s = await dockerGet(`/containers/${id}/stats?stream=false&one-shot=true`, 10_000);
    const m = s.memory_stats || {};
    const st = m.stats || {};
    if (!Number.isFinite(m.usage)) return null;
    return {
      ws: Math.max(0, m.usage - (st.inactive_file || 0)),
      anon: (st.anon || 0) + (st.kernel || 0) + (st.shmem || 0),
      peak: Number.isFinite(m.max_usage) ? m.max_usage : m.usage,
    };
  } catch {
    return null;
  }
}

function cgroupMem(id) {
  const dir = path.join(HOST_CGROUP, "system.slice", `docker-${id}.scope`);
  const stat = parseKV(readText(path.join(dir, "memory.stat")));
  const curText = readText(path.join(dir, "memory.current"));
  if (curText == null) return null;
  const current = Number(curText);
  const peak = Number(readText(path.join(dir, "memory.peak")));
  if (!Number.isFinite(current)) return null;
  return {
    ws: Math.max(0, current - (stat.inactive_file || 0)),
    anon: (stat.anon || 0) + (stat.kernel || 0) + (stat.shmem || 0),
    peak: Number.isFinite(peak) ? peak : current,
  };
}

const workRe = new RegExp(
  `^${HOST_HOME_REAL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/actions-runner-(\\d+)/_work`,
);

async function jobContainers() {
  // runner number -> [container ids]
  const out = new Map();
  let list = [];
  try {
    list = await dockerGet("/containers/json");
  } catch (e) {
    return { out, total: 0, error: String(e) };
  }
  for (const c of list) {
    const m = (c.Mounts || []).map((x) => (x.Source || "").match(workRe)).find(Boolean);
    if (!m) continue;
    const n = Number(m[1]);
    if (!out.has(n)) out.set(n, []);
    out.get(n).push(c.Id);
  }
  return { out, total: [...out.values()].reduce((a, b) => a + b.length, 0) };
}

// Live job tracking: runner -> { file, name, started, peakWs, peakAnon, peakCg, ids:Set, gated }
const live = new Map();
const upsertJobMem = db.prepare(`
INSERT INTO job_mem (worker_log, runner, name, started_at, ended_at, peak_ws, peak_anon, peak_cg, containers, gated)
VALUES (@file, @runner, @name, @started, @ended, @peakWs, @peakAnon, @peakCg, @containers, @gated)
ON CONFLICT(worker_log) DO UPDATE SET
  name = excluded.name, ended_at = excluded.ended_at,
  peak_ws = MAX(peak_ws, excluded.peak_ws), peak_anon = MAX(peak_anon, excluded.peak_anon),
  peak_cg = MAX(peak_cg, excluded.peak_cg), containers = excluded.containers,
  gated = MAX(gated, excluded.gated)`);

function flushJob(runner, j, ended) {
  if (!j.ids.size) return; // never saw a job container (e.g. job not started yet)
  upsertJobMem.run({
    file: j.file,
    runner,
    name: j.name || "(unknown)",
    started: j.started,
    ended,
    peakWs: j.peakWs,
    peakAnon: j.peakAnon,
    peakCg: j.peakCg,
    containers: j.ids.size,
    gated: j.gated ? 1 : 0,
  });
}

function gateFiles(ext = ".job") {
  try {
    return fs.readdirSync(GATE_DIR).filter((f) => f.endsWith(ext));
  } catch {
    return [];
  }
}

// ---------- host totals ----------

let prevCpu = null;
function cpuPercent() {
  const line = (readText("/proc/stat") || "").split("\n")[0];
  const v = line.trim().split(/\s+/).slice(1).map(Number);
  if (v.length < 4) return null;
  const idle = v[3] + (v[4] || 0);
  const total = v.reduce((a, b) => a + b, 0);
  const prev = prevCpu;
  prevCpu = { idle, total };
  if (!prev || total === prev.total) return null;
  return 100 * (1 - (idle - prev.idle) / (total - prev.total));
}

function memInfo() {
  const kv = parseKV(readText("/proc/meminfo"));
  const total = (kv.MemTotal || 0) * 1024;
  const avail = (kv.MemAvailable || 0) * 1024;
  return { total, used: total - avail };
}

function diskInfo() {
  try {
    const s = fs.statfsSync(DISK_PATH);
    const total = s.blocks * s.bsize;
    return { total, used: total - s.bavail * s.bsize, avail: s.bavail * s.bsize };
  } catch {
    return { total: 0, used: 0, avail: 0 };
  }
}

// ---------- loops ----------

let runners = listRunners();
let cpuAccum = [];
let lastState = new Map(); // runner -> { state, job, memWs }
let lastContainers = 0;

const upsertRunner = db.prepare(
  "INSERT INTO runners (runner, name) VALUES (?, ?) ON CONFLICT(runner) DO UPDATE SET name = excluded.name",
);
function refreshRunners() {
  runners = listRunners();
  for (const r of runners) upsertRunner.run(r.n, r.name);
}

async function fastTick() {
  const c = cpuPercent();
  if (c != null) cpuAccum.push(c);
  const procs = scanProcesses();
  const { out: containers, total } = await jobContainers();
  lastContainers = total;
  const gated = new Set(gateFiles().map((f) => f.replace(/\.job$/, "")));
  const now = Date.now();

  for (const r of runners) {
    const p = procs.get(r.n) || { listener: false, worker: false };
    const state = !p.listener ? "offline" : p.worker ? "busy" : "idle";
    const file = p.worker ? newestWorkerLog(r.dir) : null;
    let j = live.get(r.n);

    // Job ended or a new job replaced it.
    if (j && (!p.worker || (file && file !== j.file))) {
      flushJob(r.n, j, now);
      live.delete(r.n);
      j = null;
    }
    if (p.worker && file && !j) {
      j = {
        file,
        name: null,
        started: workerLogTime(file) || now,
        peakWs: 0,
        peakAnon: 0,
        peakCg: 0,
        ids: new Set(),
        gated: false,
      };
      live.set(r.n, j);
    }
    let memWs = 0;
    if (j) {
      if (!j.name) j.name = jobNameOf(file);
      if (gated.has(r.name)) j.gated = true;
      for (const id of containers.get(r.n) || []) {
        const m = await containerMem(id);
        if (!m) continue;
        j.ids.add(id);
        memWs += m.ws;
        j.peakWs = Math.max(j.peakWs, m.ws);
        j.peakAnon = Math.max(j.peakAnon, m.anon);
        j.peakCg = Math.max(j.peakCg, m.peak);
      }
    }
    lastState.set(r.n, { state, job: j ? j.name : null, memWs });
  }
}

const insertSample = db.prepare(`INSERT OR REPLACE INTO samples
  (ts, cpu, mem_used, mem_total, disk_used, disk_total, online, busy, containers, gate_used, gate_slots)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insertRunnerSample = db.prepare(
  "INSERT OR REPLACE INTO runner_samples (ts, runner, state, job, mem_ws) VALUES (?, ?, ?, ?, ?)",
);

function sampleTick() {
  const ts = Date.now();
  const cpu = cpuAccum.length ? cpuAccum.reduce((a, b) => a + b, 0) / cpuAccum.length : null;
  cpuAccum = [];
  const mem = memInfo();
  const disk = diskInfo();
  const states = [...lastState.values()];
  // gate_used = jobs waiting at the soft gate now; gate_slots = the gate's free-memory threshold in GB.
  const waiting = gateFiles(".wait").length;
  const thresholdGb = Math.round(GATE_MIN_FREE_MB / 1024);
  const tx = db.transaction(() => {
    insertSample.run(
      ts,
      cpu,
      mem.used,
      mem.total,
      disk.used,
      disk.total,
      states.filter((s) => s.state !== "offline").length,
      states.filter((s) => s.state === "busy").length,
      lastContainers,
      waiting,
      thresholdGb,
    );
    for (const [n, s] of lastState) insertRunnerSample.run(ts, n, s.state, s.job, s.memWs);
    // Keep the open jobs' peaks in the DB so a restart loses little.
    for (const [n, j] of live) flushJob(n, j, null);
  });
  tx();
}

const insertSize = db.prepare("INSERT OR REPLACE INTO sizes (ts, kind, key, bytes) VALUES (?, ?, ?, ?)");

// Sizes come from runner-dash-du.sh on the host (see host/), not from du in this container.
let lastSizesTs = 0;
function workspaceTick() {
  const raw = readText(SIZES_FILE);
  if (!raw) return;
  const j = JSON.parse(raw);
  if (!j.ts || j.ts === lastSizesTs) return;
  lastSizesTs = j.ts;
  const tx = db.transaction(() => {
    for (const [n, b] of Object.entries(j.workspace || {})) {
      if (b != null) insertSize.run(j.ts, "workspace", String(n), b);
    }
    if (j.cache != null) insertSize.run(j.ts, "cache", "ci-cache", j.cache);
  });
  tx();
}

async function bigSizeTick() {
  const ts = Date.now();
  try {
    const df = await dockerGet("/system/df", 120_000);
    const images = df.LayersSize || 0;
    const ctrs = (df.Containers || []).reduce((a, c) => a + (c.SizeRw || 0), 0);
    const vols = (df.Volumes || []).reduce((a, v) => a + Math.max(0, v.UsageData?.Size || 0), 0);
    const build = (df.BuildCache || []).reduce((a, b) => a + (b.Size || 0), 0);
    insertSize.run(ts, "docker", "total", images + ctrs + vols + build);
    insertSize.run(ts, "docker", "images", images);
    insertSize.run(ts, "docker", "build_cache", build);
  } catch (e) {
    log("docker df failed", String(e));
  }
}

function prune() {
  const cut = Date.now() - RETAIN_DAYS * 86_400_000;
  db.prepare("DELETE FROM samples WHERE ts < ?").run(cut);
  db.prepare("DELETE FROM runner_samples WHERE ts < ?").run(cut);
  db.prepare("DELETE FROM sizes WHERE ts < ?").run(cut);
}

function every(ms, fn, name) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (e) {
      log(`${name} failed`, e?.stack || String(e));
    } finally {
      running = false;
    }
  };
  run();
  return setInterval(run, ms);
}

refreshRunners();
log(`runners: ${runners.map((r) => r.n).join(",")}; db ${DB_PATH}`);
every(60_000, refreshRunners, "runners");
every(FAST_MS, fastTick, "fast");
setTimeout(() => every(SAMPLE_MS, sampleTick, "sample"), 6_000);
every(10_000, () => scanRunnerLogs(runners), "runner logs");
every(30_000, workspaceTick, "workspace");
every(BIG_SIZE_MS, bigSizeTick, "sizes");
every(3_600_000, prune, "prune");

process.on("SIGTERM", () => {
  for (const [n, j] of live) flushJob(n, j, null);
  db.close();
  process.exit(0);
});
