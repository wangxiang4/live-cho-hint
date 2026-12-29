/** Collect interviewer segments until speech settles. Providers may emit
 * partials without a final, or commit clauses ending in a comma. */
export class InterviewerAutoAnswer {
  private committed = '';
  private partial = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastIdentity = '';
  private lastDispatchAt = 0;

  constructor(
    private readonly dispatch: (question: string) => void,
    private readonly quietMs: number | (() => number) = 500,
  ) {}

  private join(left: string, right: string): string {
    if (!left || right.startsWith(left)) return right;
    if (left.endsWith(right)) return left;
    // Providers may repeat the end of a committed segment in the next
    // segment, or revise punctuation in a cumulative transcript.
    const stem = left.replace(/[,，、:：.!！?？。]+$/u, '').trimEnd();
    if (stem.length >= 4 && right.toLowerCase().startsWith(stem.toLowerCase())) return right;
    if (stem !== left) {
      for (let n = Math.min(stem.length, right.length); n >= 2; n--) {
        if (stem.slice(-n).toLowerCase() !== right.slice(0, n).toLowerCase()) continue;
        const boundary = n === stem.length || /[\s,，、:：]/u.test(stem[stem.length - n - 1]);
        const end = n === right.length || /[\s,，、:：.!！?？。]/u.test(right[n]);
        if (boundary && end) return (left + right.slice(n)).trimEnd();
      }
    }
    const limit = Math.min(left.length, right.length);
    for (let n = limit; n >= 2; n--) {
      if (left.slice(-n).toLowerCase() !== right.slice(0, n).toLowerCase()) continue;
      const startsAtBoundary = n === left.length || /[\s,，、:：]/u.test(left[left.length - n - 1]);
      const endsAtBoundary = n === right.length || /[\s,，、:：.!！?？。]/u.test(right[n]);
      const cjk = /[\u3400-\u9fff]/u.test(right.slice(0, n));
      if ((startsAtBoundary && endsAtBoundary) || cjk) return left + right.slice(n);
    }
    return `${left} ${right}`;
  }

  private identity(text: string): string {
    return text.toLowerCase().replace(/[\s。.!！?？,，、:：]+/gu, '');
  }

  ingest(speaker: 'interviewer' | 'user', text: string, final: boolean): void {
    const segment = text.trim();
    if (speaker !== 'interviewer' || !segment) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = typeof this.quietMs === 'function' ? this.quietMs() : this.quietMs;
    if (final) {
      this.committed = this.join(this.committed, segment);
      this.partial = '';
    } else {
      this.partial = segment;
    }
    // A missing final or a trailing comma must never leave the turn stuck.
    const needsMoreTime = !final || /[,，、:：\-—]$/u.test(this.committed);
    this.timer = setTimeout(() => {
      this.timer = null;
      const question = (this.partial ? this.join(this.committed, this.partial) : this.committed).trim();
      this.committed = '';
      this.partial = '';
      const identity = this.identity(question);
      if (!identity) return;
      // Some providers send the same final again after a partial fallback.
      if (identity === this.lastIdentity && Date.now() - this.lastDispatchAt < 3000) return;
      this.lastIdentity = identity;
      this.lastDispatchAt = Date.now();
      this.dispatch(question);
    }, needsMoreTime ? Math.max(wait * 2, 800) : wait);
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.committed = '';
    this.partial = '';
    this.lastIdentity = '';
    this.lastDispatchAt = 0;
  }
}
