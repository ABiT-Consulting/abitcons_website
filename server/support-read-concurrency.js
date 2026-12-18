/**
 * Bounded read-only work with stable output order. A failed read stops new work;
 * already-started reads are drained before rejection. Never use this for writes.
 */
export async function mapSupportReads(values, read, concurrency = 4) {
  if (!Array.isArray(values) || typeof read !== "function" ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new TypeError("Invalid bounded read configuration.");
  }
  const results = new Array(values.length);
  let next = 0, failed = false, failure;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (!failed && next < values.length) {
      const index = next++;
      try { results[index] = await read(values[index], index); }
      catch (error) { if (!failed) { failed = true; failure = error; } }
    }
  }));
  if (failed) throw failure;
  return results;
}
