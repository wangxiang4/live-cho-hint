import { spawn } from 'node:child_process';
import type { App } from 'electron';

// Opt-in development test. Exercise the real meeting pipeline and the configured
// providers using a spoken question on the system output.
export async function runDevAudioSelfTest(state: any, app: App): Promise<void> {
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const start = Date.now();
  const stats = { chunks: 0, peak: 0, transcripts: 0, dispatches: 0, tokens: 0 };
  let firstTranscript = 0;
  let firstToken = 0;
  let dispatchedAt = 0;
  const originalWire = state.wireSystemCapture.bind(state);
  state.wireSystemCapture = (capture: any, ...args: any[]) => {
    capture.on('data', (chunk: Buffer) => {
      stats.chunks++;
      for (let i = 0; i + 1 < chunk.length; i += 2) {
        stats.peak = Math.max(stats.peak, Math.abs(chunk.readInt16LE(i)));
      }
    });
    return originalWire(capture, ...args);
  };
  const originalEmit = state.emitTranscriptToSurfaces.bind(state);
  state.emitTranscriptToSurfaces = (payload: any) => {
    if (payload.speaker === 'interviewer' && payload.text?.trim()) {
      stats.transcripts++;
      firstTranscript ||= Date.now();
    }
    return originalEmit(payload);
  };
  const originalDispatch = state.interviewerAutoAnswer.dispatch;
  state.interviewerAutoAnswer.dispatch = (question: string) => {
    stats.dispatches++;
    dispatchedAt = Date.now();
    return originalDispatch(question);
  };
  const onToken = (token: string) => {
    if (token?.trim()) {
      stats.tokens++;
      firstToken ||= Date.now();
    }
  };
  state.intelligenceManager.on('suggested_answer_token', onToken);
  try {
    console.log('[AudioSelfTest] starting real meeting');
    await state.startMeeting({ doNotPersist: true, title: 'Audio self-test' });
    await sleep(2000);
    const speech = spawn('/usr/bin/say', ['What is the difference between HashMap and ConcurrentHashMap in Java?']);
    speech.on('error', error => console.error('[AudioSelfTest] speech failed', error.message));
    await sleep(30000);
  } catch (error) {
    console.error('[AudioSelfTest] meeting failed', error);
  } finally {
    console.log('[AudioSelfTest] result', JSON.stringify({
      ...stats, elapsedMs: Date.now() - start,
      transcriptToTokenMs: firstTranscript && firstToken ? firstToken - firstTranscript : null,
      dispatchToTokenMs: dispatchedAt && firstToken ? firstToken - dispatchedAt : null,
      systemSignal: stats.peak > 0, passed: stats.peak > 0 && stats.transcripts > 0 && stats.dispatches > 0 && stats.tokens > 0,
    }));
    state.intelligenceManager.off('suggested_answer_token', onToken);
    try { await state.endMeeting({ quiet: true }); } catch (error) { console.error('[AudioSelfTest] stop failed', error); }
    app.quit();
  }
}
