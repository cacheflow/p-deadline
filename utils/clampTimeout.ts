/**
 * Maximum signed 32-bit integer delay supported by setTimeout in Node.js and browsers (~24.85 days).
 * Values above this overflow to 1ms in Node.js with TimeoutOverflowWarning.
 */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export function clampTimeoutMs(timeoutMs: number): number {
  if (typeof timeoutMs !== "number" || Number.isNaN(timeoutMs)) {
    throw new RangeError("timeoutMs must be a valid number");
  }

  if (timeoutMs <= 0) {
    return 0;
  }

  if (timeoutMs > MAX_TIMEOUT_MS) {
    return MAX_TIMEOUT_MS;
  }

  return timeoutMs;
}
