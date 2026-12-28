import autocannon from "autocannon";

const BASE_URL = process.env.BENCH_URL ?? "http://localhost:4000";
const DURATION = Number(process.env.BENCH_DURATION ?? 8);
const CONNECTIONS = Number(process.env.BENCH_CONNECTIONS ?? 20);
const LABEL = process.env.BENCH_LABEL ?? "";

const targets = [
  { name: "GET /api/health", path: "/api/health" },
  { name: "GET /api/cities", path: "/api/cities" },
  { name: "GET /api/properties?limit=20", path: "/api/properties?limit=20" },
];

async function runTarget(target) {
  const url = `${BASE_URL}${target.path}`;

  // First request warms the Redis cache (when REDIS_URL is configured);
  // second probe records the actual steady-state X-Cache header during autocannon.
  const coldProbe = await fetch(url);
  const coldCache = coldProbe.headers.get("x-cache") ?? "N/A";
  await coldProbe.text();

  const warmProbe = await fetch(url);
  const warmCache = warmProbe.headers.get("x-cache") ?? "N/A";
  await warmProbe.text();

  const result = await autocannon({
    url,
    connections: CONNECTIONS,
    duration: DURATION,
  });

  return {
    name: target.name,
    status: warmProbe.status,
    cacheHeader: coldCache === "N/A" && warmCache === "N/A" ? "N/A" : `${coldCache} -> ${warmCache}`,
    rps: Math.round(result.requests.average),
    p50: result.latency.p50,
    p97_5: result.latency.p97_5 ?? result.latency.p99 ?? result.latency.average,
    p99: result.latency.p99,
    rateLimited: result["4xx"] ?? 0,
    errors: result.errors + result.non2xx,
  };
}

async function main() {
  const heading = LABEL ? ` [${LABEL}]` : "";
  console.log(`Benchmarking ${BASE_URL}${heading} (${CONNECTIONS} connections, ${DURATION}s each)...\n`);
  const rows = [];

  for (const target of targets) {
    rows.push(await runTarget(target));
  }

  console.log("| Endpoint | Status | X-Cache (cold -> warm) | Req/sec | p50 (ms) | p97.5 (ms) | p99 (ms) | Errors (4xx) |");
  console.log("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of rows) {
    console.log(
      `| \`${row.name}\` | ${row.status} | ${row.cacheHeader} | ${row.rps} | ${row.p50} | ${row.p97_5} | ${row.p99} | ${row.errors} (${row.rateLimited}) |`,
    );
  }
}

main().catch((error) => {
  console.error("Benchmark failed. Make sure the API server is running at", BASE_URL);
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
