import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createGpuSampler, parseNvidiaGpus, readDrmGpus } from "../plugins/host-monitor/server/gpus";
import { trafficHistory } from "../plugins/host-monitor/client/traffic";
import { startSampler } from "../plugins/host-monitor/server/sampler";
import { gpuActivityRatio, gpuSummary } from "../plugins/host-monitor/client/format";

const MIB = 1024 * 1024;

test("the footer hides absent GPUs and distinguishes idle devices from missing utilization", () => {
  const gpus = parseNvidiaGpus([
    "0, 0000:01:00.0, First, 0, 0, 8192, 40",
    "1, 0000:02:00.0, Second, 81, 4096, 8192, 61",
    "2, 0000:03:00.0, Third, N/A, 0, 8192, N/A",
  ].join("\n"));
  assert.equal(gpuSummary(undefined), null);
  assert.equal(gpuSummary([]), null);
  assert.equal(gpuSummary([gpus[0]])?.average, 0);
  assert.deepEqual(gpuSummary(gpus), { total: 3, active: 1, unknown: 1, average: 40.5, peak: 81 });
  assert.equal(gpuActivityRatio(gpuSummary(gpus)!), "1–2/3");
  assert.deepEqual(gpuSummary([gpus[2]]), { total: 1, active: 0, unknown: 1, average: null, peak: null });
  assert.equal(gpuActivityRatio(gpuSummary([gpus[2], gpus[2]])!), "—/2");
});

test("four busy GPUs among eight report occupancy and group load separately from the busiest device", () => {
  const gpus = parseNvidiaGpus(Array.from({ length: 8 }, (_, index) =>
    `${index}, 0000:0${index}:00.0, RTX 4090, ${index < 4 ? 0 : 99}, 800, 24576, 45`).join("\n"));
  const summary = gpuSummary(gpus)!;
  assert.deepEqual(summary, { total: 8, active: 4, unknown: 0, average: 49.5, peak: 99 });
  assert.equal(gpuActivityRatio(summary), "4/8");
  for (const load of [0, 0.5]) {
    const group = gpuSummary(gpus.map(gpu => ({ ...gpu, utilizationPercent: load })))!;
    assert.equal(gpuActivityRatio(group), load ? "8/8" : "0/8");
  }
});

test("reads separate NVIDIA devices and preserves counters the driver omits", () => {
  const gpus = parseNvidiaGpus([
    '0, 00000000:01:00.0, "NVIDIA GPU, fixture", 35, 1024, 8192, 68',
    "1, [N/A], NVIDIA A100, [Not Supported], 0, 40960, N/A",
    "invalid line",
  ].join("\r\n"));
  assert.deepEqual(gpus, [
    { id: "0000:01:00.0", deviceLabel: "0", name: "NVIDIA GPU, fixture", utilizationPercent: 35,
      vramUsedBytes: 1024 * MIB, vramTotalBytes: 8192 * MIB, temperatureCelsius: 68 },
    { id: "nvidia-1", deviceLabel: "1", name: "NVIDIA A100", utilizationPercent: null,
      vramUsedBytes: 0, vramTotalBytes: 40960 * MIB, temperatureCelsius: null },
  ]);
});

test("reads AMD sysfs counters as bytes and ignores display connectors", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-drm-"));
  try {
    const device = path.join(root, "card0", "device");
    await mkdir(path.join(device, "hwmon", "hwmon7"), { recursive: true });
    await mkdir(path.join(root, "card0-DP-1"));
    const values = {
      vendor: "0x1002",
      product_name: "AMD Radeon fixture",
      gpu_busy_percent: "48",
      mem_info_vram_used: "1073741824",
      mem_info_vram_total: "8589934592",
      "hwmon/hwmon7/temp1_input": "51250",
    };
    await Promise.all(Object.entries(values).map(([name, value]) => writeFile(path.join(device, name), `${value}\n`)));
    assert.deepEqual(await readDrmGpus(root), [
      { id: "card0", deviceLabel: "card0", name: "AMD Radeon fixture", utilizationPercent: 48,
        vramUsedBytes: 1024 * MIB, vramTotalBytes: 8192 * MIB, temperatureCelsius: 51.25 },
    ]);
    assert.deepEqual(await readDrmGpus(root, undefined, new Set(["card0"])), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("all eight GPUs retain driver indices and share one probe across views", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T00:00:00Z") });
  const indices = [0, 2, 5, 7, 1, 3, 4, 6];
  const output = indices.map((i) =>
    `${i}, 00000000:${10 + i}:00.0, NVIDIA A100, ${i === 7 ? 96 : 0}, ${i * 1024}, 81920, ${42 + i}`,
  ).join("\n");
  let probes = 0;
  const sampler = createGpuSampler(async () => { probes++; return parseNvidiaGpus(output); });
  try {
    const [gpus, popover, detail] = await Promise.all([sampler.read(), sampler.read(), sampler.read()]);
    assert.equal(gpus.length, 8);
    assert.equal(new Set(gpus.map((gpu) => gpu.id)).size, 8);
    assert.deepEqual(gpus.map((gpu) => gpu.deviceLabel), ["0", "1", "2", "3", "4", "5", "6", "7"]);
    assert.equal(gpus[7].vramUsedBytes, 7 * 1024 * MIB);
    assert.equal(gpuActivityRatio(gpuSummary(gpus)!), "1/8");
    assert.equal(popover, gpus);
    assert.equal(detail, gpus);
    t.mock.timers.tick(9_999);
    await sampler.read();
    assert.equal(probes, 1);
    t.mock.timers.tick(1);
    await sampler.read();
    assert.equal(probes, 2);
  } finally {
    sampler.stop();
  }
});

test("shares one GPU probe and backs off without readings", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: new Date("2026-11-18T00:00:00Z") });
  let probes = 0;
  let complete: () => void = () => {};
  const sampler = createGpuSampler(() => {
    probes += 1;
    return new Promise((resolve) => { complete = () => resolve([]); });
  });
  try {
    t.mock.timers.tick(60_000);
    assert.equal(probes, 0);
    const concurrent = Array.from({ length: 32 }, () => sampler.read());
    t.mock.timers.tick(60_000);
    concurrent.push(sampler.read());
    assert.equal(probes, 1);
    complete();
    await Promise.all(concurrent);
    t.mock.timers.tick(59_999);
    assert.deepEqual(await sampler.read(), []);
    assert.equal(probes, 1);
    t.mock.timers.tick(1);
    const refreshed = sampler.read();
    assert.equal(probes, 2);
    complete();
    await refreshed;
  } finally {
    sampler.stop();
  }
});

test("samples on demand, coalesces bursts and bounds history", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: new Date("2026-11-18T00:00:00Z") });
  const sampler = startSampler();
  try {
    t.mock.timers.tick(60_000);
    const responses = await Promise.all(Array.from({ length: 32 }, () => sampler.read()));
    assert.ok(responses.every((response) => response.history.length === 1));
    assert.equal(responses[0].current.networkRateAvailable, false);
    t.mock.timers.tick(1_999);
    assert.equal((await sampler.read()).history.length, 1);
    t.mock.timers.tick(1);
    assert.equal((await sampler.read()).history.length, 2);
    t.mock.timers.tick(30_120);
    const slower = await sampler.read();
    assert.equal(slower.history.length, 3);
    if (slower.network) assert.equal(slower.current.networkRateAvailable, true);
    for (let i = 0; i < 95; i += 1) {
      t.mock.timers.tick(2_000);
      await sampler.read();
    }
    assert.equal((await sampler.read()).history.length, 90);
    t.mock.timers.tick(60_000);
    const resumed = await sampler.read();
    assert.equal(resumed.history.length, 1);
    assert.equal(resumed.current.networkRateAvailable, false);
  } finally {
    sampler.stop();
  }
});

test("duplex traffic uses one scale, actual sample times and only contiguous readings", () => {
  const sample = (at: number, rx: number, tx: number, networkRateAvailable = true) =>
    ({ at, rxBytesPerSec: rx, txBytesPerSec: tx, networkRateAvailable });
  const readings = [sample(0, 0, 0, false), sample(1000, 512, 1024), sample(2000, 2048, 0), sample(10000, 0, 64)];
  const chart = trafficHistory(readings)!;
  assert.equal(chart.peak, 2048);
  assert.equal(chart.seconds, 10);
  assert.ok(Math.abs(chart.columns[0].rx - 768) < 1e-9);
  const downloaded = chart.columns.reduce((sum, bin) => sum + bin.rx, 0) * chart.seconds / chart.columns.length;
  const uploaded = chart.columns.reduce((sum, bin) => sum + bin.tx, 0) * chart.seconds / chart.columns.length;
  assert.ok(Math.abs(downloaded - (512 + 2048)) < 1e-9);
  assert.ok(Math.abs(uploaded - (1024 + 8 * 64)) < 1e-9);
  const steady = trafficHistory([sample(0, 0, 0, false), ...[2000, 4000, 34000].map(at => sample(at, 1024, 2048))])!;
  assert.equal(steady.seconds, 34);
  assert.equal(steady.columns.length, 3);
  assert.ok(steady.columns.every(bin => Math.abs(bin.rx - 1024) < 1e-9 && Math.abs(bin.tx - 2048) < 1e-9));
  assert.equal(trafficHistory([...readings, sample(12000, 0, 0, false), sample(14000, 512, 0)]), null);
  assert.equal(trafficHistory([sample(1, 0, 0), sample(2001, 0, 0)])?.peak, 0);
});
