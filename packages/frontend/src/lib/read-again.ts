/** How long a read waits before it is sent again, in ms, one entry per try. */
export const askAgainAfter = [500, 1500];
/** A try that took this long was no short gap: a proxy may have cut off a heavy report. */
const NO_GAP_AFTER = 10_000;

export const isJson = (res: Response) =>
  (res.headers.get("content-type") || "").includes("application/json");

/**
 * Sends a read again when it meets a short gap, such as a server that restarts
 * or a phone that changes networks: nothing answered, or a proxy did. Only for
 * reads: a change that got no answer may have worked.
 */
export async function readAgain(
  read: () => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  for (const wait of askAgainAfter) {
    const started = performance.now();
    const short = () => performance.now() - started < NO_GAP_AFTER && !signal?.aborted;
    try {
      const res = await read();
      // In JSON it is the app's own answer, and counts.
      const gap = (res.status === 502 || res.status === 503) && !isJson(res);
      if (!gap || !short()) return res;
    } catch (err) {
      // fetch throws a TypeError when no answer came.
      if (!(err instanceof TypeError) || !short()) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return read();
}
