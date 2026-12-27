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

test('wait boundary and irrelevant speaker or empty events', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '第一题？', true);
  tick(499);
  queue.ingest('user', '继续', true);
  queue.ingest('interviewer', '  ', true);
  assert.deepEqual(answers, []);
  tick(1);
  assert.deepEqual(answers, ['第一题？']);
});

test('five independent turns with duplicate commits and revised partials', t => {
  const { queue, answers, tick } = setup(t);
  for (let i = 1; i <= 5; i++) {
    queue.ingest('interviewer', '问题', false);
    queue.ingest('interviewer', '问题 ' + i + '？', true);
    queue.ingest('interviewer', '问题 ' + i + '？', true);
    tick(500);
  }
  assert.deepEqual(answers, Array.from({ length: 5 }, (_, i) => '问题 ' + (i + 1) + '？'));
});

test('continuing speech delays a pending answer and combines clauses', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '解释 GIL，', true);
  tick(600);
  queue.ingest('interviewer', '再解释锁', false);
  tick(300);
  queue.ingest('interviewer', '再解释锁？', true);
  tick(499);
  assert.deepEqual(answers, []);
  tick(1);
  assert.deepEqual(answers, ['解释 GIL， 再解释锁？']);
});

test('missing final and comma commits eventually recover', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '只有临时转写？', false);
  tick(999);
  assert.deepEqual(answers, []);
  tick(1);
  queue.ingest('interviewer', '逗号结尾，', true);
  tick(1000);
  assert.deepEqual(answers, ['只有临时转写？', '逗号结尾，']);
});

test('late identical final is suppressed but later repeated questions work', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '重复问题？', false);
  tick(1000);
  queue.ingest('interviewer', '重复问题？', true);
  tick(500);
  assert.equal(answers.length, 1);
  tick(3000);
  queue.ingest('interviewer', '重复问题？', true);
  tick(500);
  assert.equal(answers.length, 2);
});

test('reset cancels pending speech and clears deduplication', t => {
  const { queue, answers, tick } = setup(t);
  queue.ingest('interviewer', '旧问题？', true);
  queue.reset();
  tick(2000);
  assert.deepEqual(answers, []);
  queue.ingest('interviewer', '旧问题？', true);
  tick(500);
  assert.deepEqual(answers, ['旧问题？']);
});

test('wait setting validates limits and is read for each turn', t => {
  let wait = 200;
  const { queue, answers, tick } = setup(t, () => wait);
  assert.equal(autoAnswerWaitMs(200), 200);
  assert.equal(autoAnswerWaitMs(3000), 3000);
  for (const invalid of [199, 3001, NaN, Infinity, 1.5, '500', null, undefined]) {
    assert.equal(autoAnswerWaitMs(invalid), 500);
  }
  queue.ingest('interviewer', '第一题？', true);
  tick(200);
  wait = 900;
  queue.ingest('interviewer', '第二题？', true);
  tick(899);
  assert.equal(answers.length, 1);
  tick(1);
  assert.equal(answers.length, 2);
});

test('provider failure does not prevent the next answer', async () => {
  const events = [];
  const modes = [];
  const engine = Object.create(IntelligenceEngine.prototype);
  let calls = 0;
  Object.assign(engine, {
    currentGenerationId: 0, whatToAnswerCancellationToken: null,
    whatToAnswerBackgroundCancellationTokens: new Set(),
    llmHelper: { streamChat: async function* () {
      if (++calls === 1) throw new Error('network unavailable');
      yield '恢复成功';
    } },
    session: { getContext: () => [], addAssistantMessage: () => {}, pushUsage: () => {} },
    setMode: mode => modes.push(mode),
    emit: (...args) => events.push(args),
  });
  await engine.handleSuggestionTrigger({ automatic: true, lastQuestion: '第一题' });
  await engine.handleSuggestionTrigger({ automatic: true, lastQuestion: '第二题' });
  assert.equal(events.filter(e => e[0] === 'suggested_answer').length, 2);
  assert.equal(events.at(-1)[1], '恢复成功');
  assert.deepEqual(modes, ['what_to_say', 'idle', 'what_to_say', 'idle']);
});

test('a stream stalled after its first token times out and releases the engine', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const engine = Object.create(IntelligenceEngine.prototype);
  let started;
  const first = new Promise(resolve => started = resolve);
  Object.assign(engine, {
    currentGenerationId: 0, whatToAnswerCancellationToken: null,
    whatToAnswerBackgroundCancellationTokens: new Set(),
    llmHelper: { streamChat: async function* (...args) {
      yield '部分回答';
      started();
      const signal = args[7];
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    } },
    session: { getContext: () => [], addAssistantMessage: () => {}, pushUsage: () => {} },
    setMode: () => {},
    emit: (...args) => events.push(args),
  });
  const pending = engine.handleSuggestionTrigger({ automatic: true, lastQuestion: '测试' });
  await first;
  t.mock.timers.tick(20001);
  await pending;
  assert.match(events.at(-1)[1], /timed out/i);
  assert.equal(engine.whatToAnswerCancellationToken, null);
});
