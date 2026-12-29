import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { InterviewerAutoAnswer } = require('../../../dist-electron/electron/services/interviewerAutoAnswer.js');
const { autoAnswerWaitMs } = require('../../../dist-electron/electron/services/autoAnswerWait.js');
const { IntelligenceEngine } = require('../../../dist-electron/electron/IntelligenceEngine.js');

function setup(t, wait = 500) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const answers = [];
  const queue = new InterviewerAutoAnswer(q => answers.push(q), wait);
  t.after(() => queue.reset());
  return { queue, answers, tick: ms => t.mock.timers.tick(ms) };
}

for (const ms of [200, 201, 500, 1000, 2999, 3000]) {
  test('exact quiet boundary at ' + ms + 'ms', t => {
    const { queue, answers, tick } = setup(t, ms);
    queue.ingest('interviewer', '问题？', true);
    tick(ms - 1);
    assert.deepEqual(answers, []);
    tick(1);
    assert.deepEqual(answers, ['问题？']);
  });
}
test('invalid setting values fall back to the default', () => {
  for (const value of [undefined, null, '', '500', {}, [], true, -1, 0, 199, 3001, 500.5, NaN, Infinity]) {
    assert.equal(autoAnswerWaitMs(value), 500);
  }
});
test('new speech restarts the deadline at its last event', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '解释', false);
  tick(700);
  queue.ingest('interviewer', '解释事务', false);
  tick(700);
  queue.ingest('interviewer', '解释事务？', true);
  tick(499);
  assert.deepEqual(answers, []);
  tick(1);
  assert.deepEqual(answers, ['解释事务？']);
});
test('overlapping and cumulative finals do not repeat text', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', 'What is a transaction,', true);
  queue.ingest('interviewer', 'transaction and when is it atomic?', true);
  tick(500);
  queue.ingest('interviewer', 'What is GIL,', true);
  queue.ingest('interviewer', 'What is GIL and why does it matter?', true);
  tick(500);
  assert.deepEqual(answers, [
    'What is a transaction, and when is it atomic?',
    'What is GIL and why does it matter?',
  ]);
});
test('overlapping Chinese segments and repeated final', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '解释线程安全', true);
  queue.ingest('interviewer', '线程安全如何保证？', true);
  queue.ingest('interviewer', '线程安全如何保证？', true);
  tick(500);
  assert.deepEqual(answers, ['解释线程安全如何保证？']);
});
test('partial fallback, late final and reset do not leak timers', t => {
  const { queue, answers, tick } = setup(t, 200);
  queue.ingest('interviewer', '第一题？', false);
  tick(799);
  assert.deepEqual(answers, []);
  tick(1);
  queue.ingest('interviewer', '第一题？', true);
  tick(200);
  assert.equal(answers.length, 1);
  queue.ingest('interviewer', '取消的问题？', true);
  queue.reset();
  tick(5000);
  assert.equal(answers.length, 1);
  queue.ingest('interviewer', '第一题？', true);
  tick(200);
  assert.equal(answers.length, 2);
});
test('user and blank events neither dispatch nor extend the deadline', t => {
  const { queue, answers, tick } = setup(t, 200);
  queue.ingest('user', '我的问题？', true);
  queue.ingest('interviewer', '面试问题？', true);
  tick(199);
  queue.ingest('user', '嗯', false);
  queue.ingest('interviewer', '  ', true);
  tick(1);
  assert.deepEqual(answers, ['面试问题？']);
});
test('partial and comma fallback use extended deadline at maximum setting', t => {
  const { queue, answers, tick } = setup(t, 3000);
  queue.ingest('interviewer', '先说事务，', true);
  tick(5999);
  assert.deepEqual(answers, []);
  tick(1);
  assert.deepEqual(answers, ['先说事务，']);
});

test('disabling or ending a meeting aborts the automatic stream without stale output', async () => {
  for (const reason of ['disabled', 'meeting_ended']) {
    const events = [];
    let started;
    const ready = new Promise(resolve => started = resolve);
    const engine = Object.create(IntelligenceEngine.prototype);
    Object.assign(engine, {
      currentGenerationId: 0, whatToAnswerCancellationToken: null,
      whatToAnswerBackgroundCancellationTokens: new Set(), automaticGenerationId: null,
      llmHelper: { streamChat: async function* (...args) {
        started();
        await new Promise(resolve => args[7].addEventListener('abort', resolve, { once: true }));
        yield 'stale';
      } },
      session: { getContext: () => [], addAssistantMessage: () => assert.fail('stale message'), pushUsage: () => {} },
      setMode: mode => { engine.activeMode = mode; },
      emit: (...args) => events.push(args),
    });
    const pending = engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Question?' });
    await ready;
    assert.equal(engine.cancelAutomaticAnswer(reason), true);
    await pending;
    assert.deepEqual(events, []);
    assert.equal(engine.whatToAnswerCancellationToken, null);
    assert.equal(engine.activeMode, 'idle');
  }
});
