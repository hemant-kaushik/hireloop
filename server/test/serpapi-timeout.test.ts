// Fix for "SerpApi: no answer in 20 s": a longer timeout, and one retry after a timeout. Fake fetch only.
import assert from "node:assert/strict";
import { after, test } from "node:test";

const { cleanup } = await import("./helpers.ts");
const { setFetchForTest } = await import("../src/fetch/http.ts");
const { fetchSerpapi, SerpapiError } = await import("../src/fetch/serpapi.ts");

after(() => {
  setFetchForTest(null);
  cleanup();
});

const SERP = { jobs_results: [{ title: "Backend Developer", company_name: "Acme", location: "Noida", description: "Node.js", job_id: "j1", apply_options: [{ link: "https://acme.example/jobs/1" }] }] };
const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

test("a timed-out search is retried once and counts as 2 searches", async () => {
  let n = 0;
  const timeouts: number[] = [];
  setFetchForTest(async (_url, init) => {
    n++;
    timeouts.push(init.signal ? 1 : 0);
    if (n === 1) throw timeout();
    return new Response(JSON.stringify(SERP), { status: 200 });
  });
  const r = await fetchSerpapi("backend developer | Noida, India", "key", 60_000);
  assert.equal(n, 2);
  assert.equal(r.calls, 2);
  assert.equal(r.jobs.length, 1);
  assert.deepEqual(timeouts, [1, 1]);
});

test("two timeouts: the error says so and carries both searches; other errors aren't retried", async () => {
  let n = 0;
  setFetchForTest(async () => {
    n++;
    throw timeout();
  });
  await assert.rejects(fetchSerpapi("x | Noida", "key", 1000), (err: unknown) => {
    assert.ok(err instanceof SerpapiError);
    assert.equal(err.calls, 2);
    assert.match(err.message, /no answer in 1 s \(tried twice\)/);
    assert.doesNotMatch(err.message, /api_key=key/);
    return true;
  });
  assert.equal(n, 2);

  n = 0;
  setFetchForTest(async () => {
    n++;
    return new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 });
  });
  await assert.rejects(fetchSerpapi("x", "key"), (err: unknown) => err instanceof SerpapiError && err.calls === 1);
  assert.equal(n, 1);
});
