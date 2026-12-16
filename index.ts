import { toCamelCase } from './utils/toSentenceCase.ts';
import { clampTimeoutMs, MAX_TIMEOUT_MS } from './utils/clampTimeout.ts';

export { MAX_TIMEOUT_MS };

export type AbortableTask<T> = (signal: AbortSignal) => Promise<T>;

type FulfilledTuple<T extends readonly AbortableTask<unknown>[]> = {
  -readonly [K in keyof T]: Awaited<ReturnType<T[K]>>;
};

type SettledTuple<T extends readonly AbortableTask<unknown>[]> = {
  -readonly [K in keyof T]: PromiseSettledResult<Awaited<ReturnType<T[K]>>>;
};

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

async function runTasksWithAbort<T>(
  task: AbortableTask<T>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<T> {
  const taskController = new AbortController();

  const signal = externalSignal
    ? AbortSignal.any([externalSignal, taskController.signal])
    : taskController.signal;

  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));

    signal.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      taskController.abort(
        new DOMException(`Timed out after ${timeoutMs}ms`, "TimeoutError"),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([task(signal), abortPromise]);
  } 
  finally {
    clearTimeout(timer);

    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

// Overloaded toggle API (preserves heterogeneous tuple types)
export function pDeadline<const T extends readonly AbortableTask<unknown>[]>(
  tasks: T,
  options: RunOptions & { mode: "all" },
): Promise<FulfilledTuple<T>>;

export function pDeadline<const T extends readonly AbortableTask<unknown>[]>(
  tasks: T,
  options: RunOptions & { mode?: "allSettled" },
): Promise<SettledTuple<T>>;

export async function pDeadline<
  const T extends readonly AbortableTask<unknown>[],
>(
  tasks: T,
  options: RunOptions & { mode?: "all" | "allSettled" },
): Promise<FulfilledTuple<T> | SettledTuple<T>> {
  const { timeoutMs, signal: parentSignal, mode = "allSettled" } = options;
  const clampedTimeoutMs = clampTimeoutMs(timeoutMs);
  const normalizedMode = toCamelCase(mode ?? "allSettled");

  if (normalizedMode === "all") {
    return (await allWithTimeout(tasks, clampedTimeoutMs, parentSignal)) as FulfilledTuple<T>;
  }

  // the default is allSettled when we cannot match against all

  return (await allSettledWithTimeout(tasks, clampedTimeoutMs, parentSignal)) as SettledTuple<T>;
}

const allWithTimeout = async <const T extends readonly AbortableTask<unknown>[]>(
  tasks: T,
  timeoutMs: number,
  signal?: AbortSignal,
) => {
  const groupController = new AbortController();
  const sharedSignal = signal
    ? AbortSignal.any([signal, groupController.signal])
    : groupController.signal;

  const results = await Promise.all(
    tasks.map(async (task) => {
      try {
        return await runTasksWithAbort(task, timeoutMs, sharedSignal);
      } catch (err) {
        groupController.abort(err); // cancel all in-flight siblings
        throw err;
      }
    }),
  );

  return results;
}

const allSettledWithTimeout = async <const T extends readonly AbortableTask<unknown>[]>(
  tasks: T,
  timeoutMs: number,
  signal?: AbortSignal,
) => {
   const results = await Promise.allSettled(
    tasks.map((task) => runTasksWithAbort(task, timeoutMs, signal)),
  );
  return results as SettledTuple<T>;
}