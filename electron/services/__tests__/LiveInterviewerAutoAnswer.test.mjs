import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { InterviewerAutoAnswer } = require('../../../dist-electron/electron/services/interviewerAutoAnswer.js');
const { IntelligenceEngine } = require('../../../dist-electron/electron/IntelligenceEngine.js');
const { registerAnswerLengthProvider } = require('../../../dist-electron/electron/llm/answerLength.js');
const { autoAnswerWaitMs } = require('../../../dist-electron/electron/services/autoAnswerWait.js');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a committed clause waits for the rest of the question', async () => {
  const dispatched = [];
  const queue = new InterviewerAutoAnswer(q => dispatched.push(q), 25);
  queue.ingest('interviewer', 'What is', false);
  queue.ingest('interviewer', 'What is a transaction,', true);
  await wait(35);
  assert.deepEqual(dispatched, []);
  queue.ingest('interviewer', 'and when is it atomic?', true);
  await wait(35);
  assert.deepEqual(dispatched, ['What is a transaction, and when is it atomic?']);
  queue.ingest('user', 'one moment', true);
  queue.ingest('interviewer', 'What is a transaction, and when is it atomic?', true);
  await wait(35);
  assert.equal(dispatched.length, 1);
  queue.reset();
});

test('meeting reset cancels pending answers and permits the next meeting', async () => {
  const dispatched = [];
  const queue = new InterviewerAutoAnswer(q => dispatched.push(q), 25);
  queue.ingest('interviewer', 'Explain indexing', true);
  queue.reset();
  await wait(35);
  assert.deepEqual(dispatched, []);
  queue.ingest('interviewer', 'Explain indexing', true);
  await wait(35);
  assert.deepEqual(dispatched, ['Explain indexing']);
  queue.reset();
});

test('a new partial holds a committed fragment until its final arrives', async () => {
  const dispatched = [];
  const queue = new InterviewerAutoAnswer(q => dispatched.push(q), 30);
  queue.ingest('interviewer', 'Explain indexing', true);
  await wait(10);
  queue.ingest('interviewer', 'and concurrency', false);
  await wait(35);
  assert.deepEqual(dispatched, []);
  queue.ingest('interviewer', 'and concurrency?', true);
  await wait(40);
  assert.deepEqual(dispatched, ['Explain indexing and concurrency?']);
  queue.reset();
});

test('provisional questions wait for the committed transcript', async () => {
  const dispatched = [];
  const queue = new InterviewerAutoAnswer(q => dispatched.push(q), 25);
  queue.ingest('interviewer', 'What is indexing?', false);
  assert.deepEqual(dispatched, []);
  queue.ingest('interviewer', 'What is indexing?', true);
  await wait(35);
  assert.deepEqual(dispatched, ['What is indexing?']);
  queue.reset();
});

test('saved wait time is read for the next answer', async () => {
  const dispatched = [];
  let waitMs = 20;
  const queue = new InterviewerAutoAnswer(q => dispatched.push(q), () => waitMs);
  queue.ingest('interviewer', 'First question?', true);
  await wait(30);
  assert.deepEqual(dispatched, ['First question?']);
  waitMs = 65;
  queue.ingest('interviewer', 'Second question?', true);
  await wait(35);
  assert.equal(dispatched.length, 1);
  await wait(45);
  assert.deepEqual(dispatched, ['First question?', 'Second question?']);
  assert.equal(autoAnswerWaitMs(undefined), 500);
  assert.equal(autoAnswerWaitMs(900), 900);
  assert.equal(autoAnswerWaitMs(4000), 500);
  queue.reset();
});

test('five consecutive questions dispatch and stream independently, including missing finals', async () => {
  const h = harness(async function* (prompt) { yield 'Answer: ' + prompt.split('\n')[0]; });
  const pending = [];
  const queue = new InterviewerAutoAnswer(q => {
    pending.push(h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: q }));
  }, 10);
  const questions = [
    '为什么 GIL 无法保证业务线程安全？',
    '引用计数如何处理循环引用？',
    'asyncio 中阻塞操作有什么影响？',
    '描述符协议是什么？',
    '如何排查 Python 内存增长？',
  ];
  for (let i = 0; i < questions.length; i++) {
    queue.ingest('interviewer', questions[i], i !== 2);
    await wait(35 + (i === 2 ? 800 : 0));
    await Promise.all(pending);
  }
  assert.equal(pending.length, 5);
  assert.equal(h.events.filter(e => e[0] === 'suggested_answer').length, 5);
  queue.reset();
});

function harness(streamChat) {
  const events = [];
  const messages = [];
  const modes = [];
  const engine = Object.create(IntelligenceEngine.prototype);
  Object.assign(engine, {
    currentGenerationId: 0, whatToAnswerCancellationToken: null,
    whatToAnswerBackgroundCancellationTokens: new Set(),
    llmHelper: { streamChat },
    session: { getContext: () => [], addAssistantMessage: m => messages.push(m), pushUsage: () => {} },
    setMode: mode => modes.push(mode),
    emit: (name, ...args) => events.push([name, ...args]),
  });
  return { engine, events, messages, modes };
}

test('automatic request streams tokens and a final without the manual planner', async () => {
  const h = harness(async function* () { yield 'A transaction '; yield 'is atomic.'; });
  await h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Explain transactions' });
  assert.deepEqual(h.events.map(e => e[0]), ['suggested_answer_token', 'suggested_answer_token', 'suggested_answer']);
  assert.equal(h.events.at(-1)[1], 'A transaction is atomic.');
  assert.deepEqual(h.modes, ['what_to_say', 'idle']);
  assert.deepEqual(h.messages, ['A transaction is atomic.']);
});

test('live answers honor the saved Shorter setting', async () => {
  let instruction = '';
  registerAnswerLengthProvider(() => 'shorter');
  try {
    const h = harness(async function* (_prompt, _images, _context, system) {
      instruction = system;
      yield 'A concise answer.';
    });
    await h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Explain indexes' });
    assert.match(instruction, /one or two concise sentences/);
    assert.match(instruction, /under 50 words/);
  } finally {
    registerAnswerLengthProvider(null);
  }
});

test('provider errors and empty streams produce a visible failure', async () => {
  for (const stream of [
    async function* () { throw new Error('missing credentials'); },
    async function* () {},
  ]) {
    const h = harness(stream);
    await h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Explain indexing' });
    assert.match(h.events.at(-1)[1], /could not answer/i);
    assert.deepEqual(h.modes, ['what_to_say', 'idle']);
  }
});

test('a newer question cancels an older stream without painting its stale final', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const h = harness(async function* () {
    if (++calls === 1) { await held; yield 'stale'; }
    else yield 'fresh';
  });
  const first = h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'First' });
  await h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Second' });
  release();
  await first;
  assert.deepEqual(h.messages, ['fresh']);
  assert.equal(h.events.filter(e => e[0] === 'suggested_answer').length, 1);
});

test('a provider that waits for abort reports the first-token timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(async function* (...args) {
    const signal = args[7];
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  });
  const pending = h.engine.handleSuggestionTrigger({ automatic: true, lastQuestion: 'Explain indexes' });
  t.mock.timers.tick(20001);
  await pending;
  assert.match(h.events.at(-1)[1], /timed out/i);
  assert.deepEqual(h.modes, ['what_to_say', 'idle']);
});
