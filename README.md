# p-deadline

Run asynchronous tasks concurrently with per-task timeouts and cooperative cancellation. Collect every result, or fail fast and signal remaining tasks to stop.

Tasks receive an `AbortSignal`, and heterogeneous tuple result types are preserved. There are no runtime package dependencies.

## Usage

```ts
import { setTimeout as delay } from 'node:timers/promises';
import { pDeadline } from 'p-deadline';

const results = await pDeadline(
  [
    async () => 'ready',
    async (signal) => {
      await delay(1_000, undefined, { signal });
      return 42;
    },
  ],
  { timeoutMs: 100 },
);

// Results remain in input order:
// [
//   { status: 'fulfilled', value: 'ready' },
//   { status: 'rejected', reason: DOMException [TimeoutError] },
// ]
```

Pass task functions rather than already-started promises so each operation can receive its cancellation signal.

## API

```ts
type AbortableTask<T> = (signal: AbortSignal) => Promise<T>;

pDeadline(tasks, { timeoutMs, mode?, signal? });
```

| Option | Required | Default | Description |
| --- | --- | --- | --- |
| `timeoutMs` | Yes | — | Timeout in milliseconds for each task, measured from when its wrapper starts. |
| `mode` | No | `'allSettled'` | Collect settled results, or use `'all'` for fail-fast behavior. |
| `signal` | No | — | Parent signal for cancelling the whole group. |

### Collect all results

The default `'allSettled'` mode returns a `PromiseSettledResult` for each task. A task failure or timeout does not abort its siblings. Task errors appear in the results rather than rejecting the outer promise.

### Fail fast

With `mode: 'all'`, the promise resolves to task values when all tasks succeed. The first observed failure or timeout rejects the group and aborts the signals of in-flight siblings with that error.

```ts
const [name, count] = await pDeadline(
  [async () => 'items', async () => 42],
  { timeoutMs: 500, mode: 'all' },
);

// name: string
// count: number
```

Both modes preserve input order and resolve to `[]` for an empty task list. There is no concurrency limit: task functions are invoked in input order without waiting for earlier promises to settle.

### External cancellation

```ts
const controller = new AbortController();

const pending = pDeadline(
  [async (signal) => {
    await delay(10_000, undefined, { signal });
    return 'finished';
  }],
  { timeoutMs: 15_000, signal: controller.signal },
);

controller.abort(new Error('Request cancelled'));
const results = await pending;
// results[0] is rejected with the cancellation reason.
```

An already-aborted parent signal prevents task invocation. During execution, parent cancellation aborts pending tasks' signals. In `'allSettled'` mode, their rejected results are collected; in `'all'` mode, the group rejects. Completed results are not retroactively changed.

## Timeout and cancellation behavior

- A timeout aborts the task signal with a `DOMException` named `TimeoutError`, with the message `Timed out after ${timeoutMs}ms`.
- The wrapper settles on timeout or cancellation even if the task ignores its signal. **Underlying work only stops if it cooperates with cancellation.** Pass the signal to operations such as `fetch` or abortable timers, and clean up resources in your tasks.
- Timers cannot interrupt synchronous code blocking the JavaScript event loop. This is not a hard execution deadline for CPU-bound work.
- Each task has its own timer; there is no shared absolute deadline. Wrapper timers and abort listeners are cleaned up when their wrapper settles.
- Timeout values are clamped to `[0, 2_147_483_647]` ms (`MAX_TIMEOUT_MS`, Node.js's signed 32-bit `setTimeout` limit) so oversized values or `Infinity` do not trigger `TimeoutOverflowWarning` or overflow to `1ms`. Passing `NaN` rejects with a `RangeError`.
- TypeScript accepts `'all'` and `'allSettled'`. At runtime, mode strings are normalized; anything that does not normalize to `'all'` falls back to settled-result behavior rather than throwing an invalid-mode error.

## Development

Requires Node.js >= 20.3.0 (for `AbortSignal.any`) at runtime; running tests directly from TypeScript source requires a Node.js version with native TypeScript stripping (verified on Node.js v26.0.0).

```sh
npm install
npm run typecheck
npm run build
npm test
```

`npm run build` compiles TypeScript and `.d.ts` declarations into `dist/`, which is mapped via `package.json` `exports`, `main`, and `types`. Tests use the built-in Node.js test runner and cover ordering, both result modes, timeouts, sibling cancellation, parent cancellation, synchronous throws, late rejections, and timer cleanup.

## License

ISC, as declared in `package.json`.
