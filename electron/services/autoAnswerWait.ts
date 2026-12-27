export const DEFAULT_AUTO_ANSWER_WAIT_MS = 500;
export const MIN_AUTO_ANSWER_WAIT_MS = 200;
export const MAX_AUTO_ANSWER_WAIT_MS = 3000;

export function autoAnswerWaitMs(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= MIN_AUTO_ANSWER_WAIT_MS && value <= MAX_AUTO_ANSWER_WAIT_MS
    ? value : DEFAULT_AUTO_ANSWER_WAIT_MS;
}
