import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_TIMEOUT_MS, pDeadline } from "./index.ts";
import { clampTimeoutMs } from "./utils/clampTimeout.ts";
import { toCamelCase } from "./utils/toSentenceCase.ts";

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason ?? new DOMException("Aborted", "AbortError"));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

describe("pDeadline", () => {
  describe('mode: "allSettled" (default)', () => {
    it("resolves heterogeneous tasks in input order even when finishing out of order", async () => {
      const results = await pDeadline(
        [
          async (signal) => {
            await delay(30, signal);
            return "first";
          },
          async (signal) => {
            await delay(5, signal);
            return 42;
          },
          async () => ({ ok: true }),
        ],
        { timeoutMs: 200 },
      );

      assert.deepEqual(results, [
        { status: "fulfilled", value: "first" },
        { status: "fulfilled", value: 42 },
        { status: "fulfilled", value: { ok: true } },
      ]);
    });

    it("captures rejections without rejecting the outer promise or aborting siblings", async () => {
      const boom = new Error("upstream 500");
      let siblingAborted = false;

      const results = await pDeadline(
        [
          async () => {
            throw boom;
          },
          async (signal) => {
            signal.addEventListener("abort", () => {
              siblingAborted = true;
            });
            await delay(25, signal);
            return "still finished";
          },
        ],
        { mode: "allSettled", timeoutMs: 200 },
      );

      assert.equal(siblingAborted, false);
      assert.equal(results[0].status, "rejected");
      assert.equal(results[0].reason, boom);
      assert.deepEqual(results[1], {
        status: "fulfilled",
        value: "still finished",
      });
    });

    it("times out slow tasks with TimeoutError, aborts their signal, and lets fast siblings finish", async () => {
      let timedOutSignal: AbortSignal | undefined;

      const results = await pDeadline(
        [
          async (signal) => {
            await delay(10, signal);
            return "fast";
          },
          async (signal) => {
            timedOutSignal = signal;
            await delay(500, signal);
            return "too slow";
          },
        ],
        { mode: "allSettled", timeoutMs: 40 },
      );

      assert.deepEqual(results[0], { status: "fulfilled", value: "fast" });
      assert.equal(results[1].status, "rejected");
      assert.ok(results[1].reason instanceof DOMException);
      assert.equal(results[1].reason.name, "TimeoutError");
      assert.equal(timedOutSignal?.aborted, true);
      assert.equal(timedOutSignal?.reason?.name, "TimeoutError");
    });

    it("enforces hard timeout even when a task completely ignores AbortSignal", async () => {
      const startedAt = Date.now();

      const results = await pDeadline(
        [
          // Intentionally ignores signal and never resolves on its own
          () => new Promise<string>(() => {}),
        ],
        { mode: "allSettled", timeoutMs: 35 },
      );

      const elapsed = Date.now() - startedAt;
      assert.equal(results[0].status, "rejected");
      assert.ok(results[0].reason instanceof DOMException);
      assert.equal(results[0].reason.name, "TimeoutError");
      assert.ok(elapsed < 250, `Expected fast timeout, took ${elapsed}ms`);
    });

    it("handles an empty task array", async () => {
      const results = await pDeadline([], { mode: "allSettled", timeoutMs: 100 });
      assert.deepEqual(results, []);
    });
  });

  describe('mode: "all" (fail-fast)', () => {
    it("resolves tuple values in input order when all tasks succeed", async () => {
      const [a, b, c] = await pDeadline(
        [
          async (signal) => {
            await delay(25, signal);
            return "alpha";
          },
          async (signal) => {
            await delay(5, signal);
            return 7;
          },
          async () => true,
        ],
        { mode: "all", timeoutMs: 200 },
      );

      assert.equal(a, "alpha");
      assert.equal(b, 7);
      assert.equal(c, true);
    });

    it("rejects immediately on first error and aborts all in-flight siblings", async () => {
      const boom = new Error("fatal db error");
      let siblingAbortReason: unknown;
      let siblingCompleted = false;

      await assert.rejects(
        () =>
          pDeadline(
            [
              async (signal) => {
                await delay(10, signal);
                throw boom;
              },
              async (signal) => {
                signal.addEventListener("abort", () => {
                  siblingAbortReason = signal.reason;
                });
                await delay(500, signal);
                siblingCompleted = true;
                return "should not complete";
              },
            ],
            { mode: "all", timeoutMs: 1000 },
          ),
        (err) => err === boom,
      );

      assert.equal(siblingCompleted, false);
      assert.equal(siblingAbortReason, boom);
    });

    it("rejects with TimeoutError and aborts slower siblings when a task times out", async () => {
      let siblingAborted = false;

      await assert.rejects(
        () =>
          pDeadline(
            [
              async (signal) => {
                await delay(500, signal);
                return "slow-1";
              },
              async (signal) => {
                signal.addEventListener("abort", () => {
                  siblingAborted = true;
                });
                await delay(500, signal);
                return "slow-2";
              },
            ],
            { mode: "all", timeoutMs: 35 },
          ),
        (err: unknown) =>
          err instanceof DOMException && err.name === "TimeoutError",
      );

      assert.equal(siblingAborted, true);
    });

    it("handles an empty task array", async () => {
      const results = await pDeadline([], { mode: "all", timeoutMs: 100 });
      assert.deepEqual(results, []);
    });
  });

  describe("parent AbortSignal propagation", () => {
    it("skips invoking tasks when parentSignal is already aborted (allSettled)", async () => {
      const controller = new AbortController();
      const customReason = new Error("client disconnected");
      controller.abort(customReason);

      let invoked = false;
      const results = await pDeadline(
        [
          async () => {
            invoked = true;
            return "nope";
          },
        ],
        { mode: "allSettled", timeoutMs: 200, signal: controller.signal },
      );

      assert.equal(invoked, false);
      assert.equal(results[0].status, "rejected");
      assert.equal(results[0].reason, customReason);
    });

    it("skips invoking tasks and rejects when parentSignal is already aborted (all)", async () => {
      const controller = new AbortController();
      const customReason = new Error("already cancelled");
      controller.abort(customReason);

      let invoked = false;
      await assert.rejects(
        () =>
          pDeadline(
            [
              async () => {
                invoked = true;
                return "nope";
              },
            ],
            { mode: "all", timeoutMs: 200, signal: controller.signal },
          ),
        (err) => err === customReason,
      );

      assert.equal(invoked, false);
    });

    it("cancels in-flight tasks mid-execution when parentSignal aborts", async () => {
      const controller = new AbortController();
      const cancelReason = new Error("request closed");
      const abortedFlags = [false, false];

      setTimeout(() => controller.abort(cancelReason), 20);

      const results = await pDeadline(
        [
          async (signal) => {
            signal.addEventListener("abort", () => {
              abortedFlags[0] = true;
            });
            await delay(500, signal);
            return 1;
          },
          async (signal) => {
            signal.addEventListener("abort", () => {
              abortedFlags[1] = true;
            });
            await delay(500, signal);
            return 2;
          },
        ],
        { mode: "allSettled", timeoutMs: 1000, signal: controller.signal },
      );

      assert.deepEqual(abortedFlags, [true, true]);
      assert.equal(results[0].status, "rejected");
      assert.equal(results[0].reason, cancelReason);
      assert.equal(results[1].status, "rejected");
      assert.equal(results[1].reason, cancelReason);
    });
  });

  describe("edge cases & cleanup", () => {
    it("does not emit unhandledRejection when a stubborn task rejects after timing out", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      try {
        const results = await pDeadline(
          [
            () =>
              new Promise<string>((_, reject) => {
                setTimeout(() => reject(new Error("late failure")), 60);
              }),
          ],
          { mode: "allSettled", timeoutMs: 20 },
        );

        assert.equal(results[0].status, "rejected");
        assert.equal((results[0].reason as DOMException).name, "TimeoutError");

        // Wait past the late rejection to verify it is cleanly swallowed
        await delay(80);
        assert.deepEqual(unhandled, []);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("handles synchronous throws inside a task and aborts siblings in all mode", async () => {
      const syncErr = new Error("sync boom");
      let siblingAborted = false;

      await assert.rejects(
        () =>
          pDeadline(
            [
              (() => {
                throw syncErr;
              }) as unknown as (signal: AbortSignal) => Promise<string>,
              async (signal) => {
                signal.addEventListener("abort", () => {
                  siblingAborted = true;
                });
                await delay(500, signal);
                return "sibling";
              },
            ],
            { mode: "all", timeoutMs: 500 },
          ),
        (err) => err === syncErr,
      );

      assert.equal(siblingAborted, true);
    });

    it("clears per-task timers when tasks resolve quickly (no timer leak)", async () => {
      const clearSpy: ReturnType<typeof setTimeout>[] = [];
      const origClear = globalThis.clearTimeout;
      globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
        if (id !== undefined) clearSpy.push(id);
        return origClear(id);
      }) as typeof clearTimeout;

      try {
        const results = await pDeadline(
          [async () => 1, async () => 2, async () => 3],
          { mode: "all", timeoutMs: 60_000 },
        );
        assert.deepEqual(results, [1, 2, 3]);
        assert.equal(clearSpy.length, 3);
      } finally {
        globalThis.clearTimeout = origClear;
      }
    });

    it("normalizes delimited and uppercased mode strings", async () => {
      assert.equal(toCamelCase("all"), "all");
      assert.equal(toCamelCase("  ALL  "), "all");
      assert.equal(toCamelCase("all-settled"), "allSettled");
      assert.equal(toCamelCase("all_settled"), "allSettled");
      assert.equal(toCamelCase("all settled"), "allSettled");

      const res = await pDeadline([async () => "ok"], {
        mode: "ALL" as unknown as "all",
        timeoutMs: 100,
      });
      assert.deepEqual(res, ["ok"]);
    });

    it("clamps timeoutMs to [0, MAX_TIMEOUT_MS] and rejects NaN with RangeError", () => {
      assert.equal(MAX_TIMEOUT_MS, 2_147_483_647);
      assert.equal(clampTimeoutMs(-Infinity), 0);
      assert.equal(clampTimeoutMs(-50), 0);
      assert.equal(clampTimeoutMs(0), 0);
      assert.equal(clampTimeoutMs(250), 250);
      assert.equal(clampTimeoutMs(MAX_TIMEOUT_MS), MAX_TIMEOUT_MS);
      assert.equal(clampTimeoutMs(MAX_TIMEOUT_MS + 1), MAX_TIMEOUT_MS);
      assert.equal(clampTimeoutMs(30 * 86_400_000), MAX_TIMEOUT_MS);
      assert.equal(clampTimeoutMs(Infinity), MAX_TIMEOUT_MS);
      assert.throws(() => clampTimeoutMs(Number.NaN), RangeError);
    });

    it("prevents Node setTimeout 32-bit overflow for huge timeouts and Infinity", async () => {
      const warnings: Error[] = [];
      const onWarning = (w: Error) => warnings.push(w);
      process.on("warning", onWarning);

      try {
        // Without clamping, Infinity and 30 days overflow to 1ms in Node and fail a 25ms task
        const [fromInfinity, fromThirtyDays] = await pDeadline(
          [
            async (signal) => {
              await delay(25, signal);
              return "survived-infinity";
            },
            async (signal) => {
              await delay(25, signal);
              return "survived-30d";
            },
          ],
          { mode: "all", timeoutMs: Number.POSITIVE_INFINITY },
        );

        assert.equal(fromInfinity, "survived-infinity");
        assert.equal(fromThirtyDays, "survived-30d");

        const [res30d] = await pDeadline(
          [
            async (signal) => {
              await delay(25, signal);
              return "ok";
            },
          ],
          { mode: "all", timeoutMs: 30 * 86_400_000 },
        );
        assert.equal(res30d, "ok");

        const overflowWarnings = warnings.filter(
          (w) => w.name === "TimeoutOverflowWarning",
        );
        assert.deepEqual(overflowWarnings, []);
      } finally {
        process.off("warning", onWarning);
      }
    });

    it("rejects with RangeError when timeoutMs is NaN", async () => {
      await assert.rejects(
        () => pDeadline([async () => "nope"], { timeoutMs: Number.NaN }),
        RangeError,
      );
    });
  });
});
