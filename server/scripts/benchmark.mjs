import autocannon from "autocannon";

const BASE_URL = process.env.BENCH_URL ?? "http://localhost:4000";
const DURATION = Number(process.env.BENCH_DURATION ?? 8);
const CONNECTIONS = Number(process.env.BENCH_CONNECTIONS ?? 20);

const targets = [
  { name: "GET /api/health", path: "/api/health" },
  { name: "GET /api/cities", path: "/api/cities" },
  { name: "GET /api/properties?limit=20", path: "/api/properties?limit=20" },
];

async function runTarget(target) {
  const url = `${BASE_URL}${target.path}`;

  // Warm one request to populate Redis cache when REDIS_URL is configured.
  const probe = await fetch(url);
  const cacheHeader = probe.headers.get("x-cache") ?? "N/A";
  await probe.text();

  const result = await autocannon({
    url,
    connections: CONNECTIONS,
    duration: DURATION,
  });

  return {
    name: target.name,
    status: probe.status,
    cacheHeader,
    rps: Math.round(result.requests.average),
    p50: result.latency.p50,
    p95: result.latency.p99 ? result.latency.p97_5 ?? result.latency.p99 : result.latency.average,
    p99: result.latency.p99,
    errors: result.errors + result.non2xx,
  };
}

async function main() {
  console.log(`Benchmarking ${BASE_URL} (${CONNECTIONS} connections, ${DURATION}s each)...\n`);
  const rows = [];

  for (const target of targets) {
    rows.push(await runTarget(target));
  }

  console.log("| Endpoint | Status | X-Cache | Req/sec | p50 (ms) | p97.5 (ms) | p99 (ms) | Errors |");
  console.log("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of rows) {
    console.log(
      `| \`${row.name}\` | ${row.status} | ${row.cacheHeader} | ${row.rps} | ${row.p50} | ${row.p95} | ${row.p99} | ${row.errors} |`,
    );
  }
}

main().catch((error) => {
  console.error("Benchmark failed. Make sure the API server is running at", BASE_URL);
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
