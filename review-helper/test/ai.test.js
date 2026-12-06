import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { aiDraft, AiError, DEFAULT_MODEL } from '../lib/ai.js';

function fakeClient(reply, { onCall } = {}) {
  const create = async (req) => {
    if (onCall) onCall(req);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { messages: { create }, beta: { messages: { create } } };
}

const okReply = (body, summary, extra = {}) => ({
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify({ body, summary }) }],
  ...extra,
});

const input = { name: '국산 햇 고구마 3kg', option: '3kg', rating: 5, tags: ['fast', 'tasty', 'slow'], memo: '아이가 잘 먹어요' };

test('요청 모양: 고른 것만 보내고, JSON 형식·낮은 노력·서버 쪽 대비를 쓴다', async () => {
  let req;
  const r = await aiDraft(input, { client: fakeClient(okReply('정말 맛있게 잘 먹었어요. 아이도 잘 먹어서 좋아요.', '맛있게 잘 먹었어요'), { onCall: (q) => { req = q; } }) });
  assert.equal(r.text, '정말 맛있게 잘 먹었어요. 아이도 잘 먹어서 좋아요.');
  assert.equal(r.summary, '맛있게 잘 먹었어요');
  assert.equal(req.model, DEFAULT_MODEL);
  assert.equal(req.output_config.effort, 'low');
  assert.equal(req.output_config.format.type, 'json_schema');
  assert.deepEqual(req.output_config.format.schema.required, ['body', 'summary']);
  assert.deepEqual(req.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(req.fallbacks, 'default');
  assert.equal(req.temperature, undefined);
  const user = req.messages[0].content;
  assert.match(user, /별점: 5점/);
  assert.match(user, /좋았던 점: 배송이 빨라요, 맛있어요/);
  assert.match(user, /아쉬운 점: 배송이 느려요/);
  assert.match(user, /메모: 아이가 잘 먹어요/);
  assert.match(req.system, /지어내지 마세요/);
});

test('대비를 받지 않는 모델은 일반 요청으로 보낸다', async () => {
  let req;
  await aiDraft(input, { model: 'claude-haiku-5-5', client: fakeClient(okReply('맛있게 잘 먹었어요. 만족해요.', '만족해요'), { onCall: (q) => { req = q; } }) });
  assert.equal(req.model, 'claude-haiku-5-5');
  assert.equal(req.betas, undefined);
  assert.equal(req.fallbacks, undefined);
});

test('요약이 길면 25자로 자른다', async () => {
  const r = await aiDraft(input, { client: fakeClient(okReply('맛있게 잘 먹었어요. 만족해요.', '가'.repeat(40))) });
  assert.equal(r.summary.length, 25);
});

test('거절, 깨진 응답, 너무 짧은 글은 AiError', async () => {
  await assert.rejects(aiDraft(input, { client: fakeClient(okReply('x', 'y', { stop_reason: 'refusal', content: [] })) }), (e) => e instanceof AiError && /기본 문장/.test(e.message));
  await assert.rejects(aiDraft(input, { client: fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }) }), /읽지 못했어요/);
  await assert.rejects(aiDraft(input, { client: fakeClient(okReply('짧아요', '짧음')) }), /너무 짧아요/);
});

test('API 오류는 알아듣기 쉬운 말로 바꾼다', async () => {
  const auth = new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }, 'bad key', new Headers());
  await assert.rejects(aiDraft(input, { client: fakeClient(auth) }), /AI 인증에 실패/);
  const rate = new Anthropic.RateLimitError(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers());
  await assert.rejects(aiDraft(input, { client: fakeClient(rate) }), /사용량/);
  const notFound = new Anthropic.NotFoundError(404, { type: 'error', error: { type: 'not_found_error', message: 'model' } }, 'model', new Headers());
  await assert.rejects(aiDraft(input, { client: fakeClient(notFound) }), /모델을 찾지 못했어요/);
  await assert.rejects(aiDraft(input, { client: fakeClient(new Error('Could not resolve authentication method')) }), /인증 정보가 없어요/);
});
