// Independent jobs run a few at a time: the pieces of a long text read aloud, the parts of a transcript summarised.

/**
 * Runs `job` on every item, at most `atOnce` together, and gives the answers in the items' own order. After a failure
 * no new job is started; the ones already running are waited for (their files and requests are never left behind), and
 * the first failure is thrown, so the caller sees what it would have seen had they run one by one.
 */
export async function inOrder<T, R>(items: readonly T[], atOnce: number, job: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed: { err: unknown } | null = null;
  const lane = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await job(items[i], i);
      } catch (err) {
        failed ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, atOnce), items.length) }, lane));
  if (failed) throw (failed as { err: unknown }).err;
  return out;
}
