// (선택 기능) Claude로 리뷰 문장을 자연스럽게 다듬는다.
// 사용자가 고른 별점·태그·메모만 보내고, 그 밖의 내용은 지어내지 말라고 지시한다.
// 인증: `ant auth login`으로 로그인했거나 ANTHROPIC_API_KEY 환경변수가 있으면 동작한다.
import { tagLabels } from './draft.js';
import { norm } from './util.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

// 서버 쪽 거절 대비(fallbacks)를 받는 모델들
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

const SYSTEM_PROMPT = `당신은 온라인 쇼핑몰 구매 후기 작성을 돕습니다. 사용자는 상품을 실제로 산 사람이고, 별점과 좋았던 점·아쉬운 점, 짧은 메모를 직접 골라 줍니다. 이것만 바탕으로 사용자 본인이 쓴 것 같은 자연스러운 한국어 후기를 씁니다.

지킬 것:
- 사용자가 준 정보만 쓰세요. 상품의 기능, 성분, 수치, 사용 기간, 다른 상품과의 비교, 사용자가 말하지 않은 경험을 지어내지 마세요. 상품명은 어떤 물건인지 알아보는 데에만 쓰고, 상품명에서 장점을 끌어내지 마세요.
- 별점과 어울리는 어조로 쓰되 과장하지 마세요.
- 존댓말 구어체(~요)로 2~5문장, 공백 포함 60~250자 정도로 쓰세요. 메모가 길면 조금 더 길어도 됩니다.
- 이모지, 해시태그, 광고 문구, 상품명 반복, 'AI'라는 말은 쓰지 마세요.
- 메모에 욕설이나 비방이 있으면 뜻은 살리고 표현은 순화하세요.
- summary는 후기를 한 줄로 줄인 25자 이내의 문장입니다.`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    body: { type: 'string', description: '후기 본문' },
    summary: { type: 'string', description: '25자 이내 한 줄 요약' },
  },
  required: ['body', 'summary'],
  additionalProperties: false,
};

export class AiError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ai_error';
  }
}

let sdkPromise = null;
async function loadSdk() {
  if (!sdkPromise) sdkPromise = import('@anthropic-ai/sdk').then((m) => m.default || m.Anthropic);
  return sdkPromise;
}

function buildUserText({ name, option, rating, tags, memo }) {
  const good = tagLabels(tags || [], 'good');
  const bad = tagLabels(tags || [], 'bad');
  return [
    `상품: ${norm(name) || '(이름 모름)'}`,
    option ? `옵션: ${norm(option)}` : null,
    `별점: ${rating}점 (5점 만점)`,
    `좋았던 점: ${good.length ? good.join(', ') : '(고르지 않음)'}`,
    `아쉬운 점: ${bad.length ? bad.join(', ') : '(고르지 않음)'}`,
    `메모: ${norm(memo) || '(없음)'}`,
  ].filter(Boolean).join('\n');
}

/**
 * @param {{name:string, option?:string, rating:number, tags:string[], memo:string}} input
 * @param {{model?:string, client?:object}} opts  client는 테스트에서 가짜를 넣을 때 쓴다.
 * @returns {Promise<{text:string, summary:string, model:string}>}
 */
export async function aiDraft(input, { model = DEFAULT_MODEL, client } = {}) {
  const Anthropic = await loadSdk();
  let api = client;
  if (!api) {
    try {
      api = new Anthropic({ maxRetries: 1, timeout: 60_000 });
    } catch {
      throw new AiError('AI 인증 정보가 없어요. 설명서(README)의 "AI로 문장 다듬기" 부분을 보고 설정해 주세요.');
    }
  }

  const request = {
    model,
    max_tokens: 4000,
    system: SYSTEM_PROMPT,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
    messages: [{ role: 'user', content: buildUserText(input) }],
  };

  let res;
  try {
    if (FALLBACK_MODELS.has(model)) {
      res = await api.beta.messages.create({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    } else {
      res = await api.messages.create(request);
    }
  } catch (e) {
    throw new AiError(describeApiError(Anthropic, e));
  }

  if (res.stop_reason === 'refusal') throw new AiError('AI가 이 내용으로는 글을 만들지 않았어요. 기본 문장으로 만들어 주세요.');
  const raw = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AiError('AI 응답을 읽지 못했어요. 다시 시도해 주세요.');
  }
  const text = norm(parsed.body);
  if (text.length < 10) throw new AiError('AI가 만든 글이 너무 짧아요. 다시 시도해 주세요.');
  let summary = norm(parsed.summary);
  if (summary.length > 25) summary = summary.slice(0, 25);
  return { text, summary, model: res.model || model };
}

function describeApiError(Anthropic, e) {
  if (Anthropic && Anthropic.CredentialsError && e instanceof Anthropic.CredentialsError) return 'AI 인증 정보가 없어요. 설명서(README)의 "AI로 문장 다듬기" 부분을 보고 설정해 주세요.';
  if (Anthropic && e instanceof Anthropic.AuthenticationError) return 'AI 인증에 실패했어요. API 키나 로그인 상태를 확인해 주세요.';
  if (Anthropic && e instanceof Anthropic.PermissionDeniedError) return '이 AI 모델을 쓸 권한이 없어요. 설정에서 모델 이름을 확인해 주세요.';
  if (Anthropic && e instanceof Anthropic.NotFoundError) return '설정한 AI 모델을 찾지 못했어요. 모델 이름을 확인해 주세요.';
  if (Anthropic && e instanceof Anthropic.RateLimitError) return 'AI 사용량이 잠시 몰렸어요. 조금 뒤에 다시 시도해 주세요.';
  if (Anthropic && e instanceof Anthropic.BadRequestError) return `AI 요청이 거절됐어요: ${String(e.message || '').slice(0, 200)}`;
  if (Anthropic && e instanceof Anthropic.APIConnectionError) return 'AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
  if (Anthropic && e instanceof Anthropic.APIError) return `AI 서버 오류가 났어요 (${e.status || '알 수 없음'}). 잠시 뒤 다시 시도해 주세요.`;
  const msg = String((e && e.message) || e || '');
  if (/auth|api key|credential/i.test(msg)) return 'AI 인증 정보가 없어요. 설명서(README)의 "AI로 문장 다듬기" 부분을 보고 설정해 주세요.';
  return `AI로 글을 만들지 못했어요: ${msg.slice(0, 200)}`;
}
