import crypto from 'node:crypto';
import { CallEngineError } from './callEngine.js';
import { objectPathFromDownloadUrl } from './signedMediaUrl.js';
import { OUTBOUND_TIMEOUT_OPTION, UPLOAD_OUTBOUND_TIMEOUT_MS } from './outboundHttp.js';

// A moderation call posts image bytes (up to the 5MB delivered-image cap, base64 in the body), so it
// gets the upload budget rather than the process default.
const UPLOAD_OPTIONS = Object.freeze({ [OUTBOUND_TIMEOUT_OPTION]: UPLOAD_OUTBOUND_TIMEOUT_MS });

/**
 * Why a sample is not coverage. A sample that no provider annotated still carries a verdict, and
 * the operator view has to be able to say which fault it was: a spent budget, a failing provider, a
 * frame with nothing in it, or a deployment with no provider key at all.
 */
export const MODERATION_COVERAGE_REASON = Object.freeze({
  BUDGET_CAP: 'budget_cap',
  ACCOUNT_CAP: 'account_cap',
  PROVIDER_ERROR: 'provider_error',
  NO_PAYLOAD: 'no_payload',
  UNVERIFIED_KEY_UNSET: 'unverified_key_unset',
  // The answer was this caller's own earlier verdict replayed inside the interval, not a sample.
  INTERVAL_CACHED: 'interval_cached'
});

export const MODERATION_STATUS = Object.freeze({
  CLEAN: 'CLEAN',
  FLAGGED: 'FLAGGED',
  BLOCKED: 'BLOCKED',
  PENDING_MANUAL_REVIEW: 'PENDING_MANUAL_REVIEW',
  REVIEWED_APPROVED: 'REVIEWED_APPROVED',
  REVIEWED_CONFIRMED: 'REVIEWED_CONFIRMED'
});

const LIKELIHOOD_SCORE = Object.freeze({
  UNKNOWN: 0,
  VERY_UNLIKELY: 0.05,
  UNLIKELY: 0.2,
  POSSIBLE: 0.5,
  LIKELY: 0.78,
  VERY_LIKELY: 0.96
});

// What a frame may be. The sampler sends JPEG, and the other two are what a browser or an older
// client could send; anything else is not an image the provider can annotate.
const IMAGE_SIGNATURES = [
  { name: 'jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    name: 'png',
    test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  },
  {
    name: 'webp',
    test: (b) =>
      b.length > 12 &&
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP'
  }
];

/**
 * Bounds what the server will look at before it looks at it.
 *
 * The route authenticates the caller, not the content: an `imageUrl` from the body is fetched by the
 * provider from wherever it points, and a base64 string is decoded and sent as an image whatever it
 * actually is. So a URL has to be an object in the app's own bucket - a caller cannot make our
 * moderation budget fetch a page of their choosing - and an uploaded payload has to be a real image
 * within a size ceiling. The real fix is a frame captured server-side (LiveKit egress), which is the
 * follow-up this rule holds the line until.
 */
export function assertSampleImagePayload({
  imageUrl = null,
  imageBase64 = null,
  bucket = '',
  env = process.env,
  maxBytes = 1_048_576
} = {}) {
  const url = String(imageUrl || '').trim();
  if (url) {
    // The bucket is the server's own storage bucket, passed by the caller that knows it (the admin
    // bridge) or taken from the environment - never anything the client supplied.
    const projectId = String(env.FIREBASE_PROJECT_ID || '').trim();
    const ownBucket = String(bucket || env.FIREBASE_STORAGE_BUCKET || (projectId ? `${projectId}.appspot.com` : '')).trim();
    // Both shapes the app's own objects come in: a Firebase download URL and a virtual-hosted
    // signed GCS URL (what the chat-media gate signs for the provider). Anything else, including
    // another project's bucket, returns '' and is refused.
    // A malformed escape (`%zz`) makes decodeURIComponent throw URIError, and the route answered
    // that with a 500. A URL the server cannot parse is a refusal, not a crash.
    let objectPath = '';
    try {
      objectPath = objectPathFromDownloadUrl(url, ownBucket);
    } catch {
      objectPath = '';
    }
    if (!ownBucket || !objectPath) {
      throw new CallEngineError(
        'IMAGE_URL_NOT_ALLOWED',
        'عنوان الصورة يجب أن يكون ملفاً داخل مساحة تخزين التطبيق نفسها',
        400
      );
    }
  }
  const raw = String(imageBase64 || '').trim();
  if (!raw) return { byteLength: 0, kind: null };
  const payload = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!payload || !/^[A-Za-z0-9+/=\s]+$/.test(payload)) {
    throw new CallEngineError('INVALID_IMAGE_PAYLOAD', 'محتوى الصورة ليس ترميز base64 صالحاً', 400);
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length === 0) {
    throw new CallEngineError('INVALID_IMAGE_PAYLOAD', 'محتوى الصورة فارغ', 400);
  }
  if (bytes.length > maxBytes) {
    throw new CallEngineError(
      'INVALID_IMAGE_PAYLOAD',
      `حجم الصورة يتجاوز الحد المسموح (${maxBytes} بايت)`,
      400
    );
  }
  const kind = IMAGE_SIGNATURES.find((sig) => sig.test(bytes))?.name || null;
  if (!kind) {
    throw new CallEngineError('INVALID_IMAGE_PAYLOAD', 'المحتوى ليس صورة JPEG أو PNG أو WebP', 400);
  }
  return { byteLength: bytes.length, kind };
}

const PROHIBITED_TEXT_SIGNALS = [
  'nude', 'nudity', 'porn', 'xxx', 'explicit_nsfw', 'sexual_act',
  'csam', 'minor_sexual', 'self_harm', 'suicide', 'gore', 'violence_extreme',
  'عاري', 'اباحي', 'إباحي', 'عنف_دموي', 'انتحار'
];

export class VisionSafeSearchProvider {
  constructor({ apiKey = '', fetchImpl = globalThis.fetch } = {}) {
    this.name = 'vision_safesearch';
    this.estimatedCostPerSampleUsd = 0.0015;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async inspect({ imageBase64 = null, imageUrl = null }) {
    if (!this.apiKey) {
      throw new Error('GOOGLE_VISION_API_KEY is not configured');
    }
    if (!imageBase64 && !imageUrl) {
      return { verdict: MODERATION_STATUS.CLEAN, riskScore: 0, labels: [], details: 'NO_IMAGE_PAYLOAD' };
    }
    const imageSpec = imageBase64
      ? { content: String(imageBase64).replace(/^data:image\/\w+;base64,/, '') }
      : { source: { imageUri: imageUrl } };

    const res = await this.fetchImpl(
      `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              image: imageSpec,
              features: [{ type: 'SAFE_SEARCH_DETECTION' }]
            }
          ]
        }),
        ...UPLOAD_OPTIONS
      }
    );
    if (!res.ok) {
      throw new Error(`Google Vision API error: ${res.status}`);
    }
    const data = await res.json();
    const annotation = data?.responses?.[0]?.safeSearchAnnotation;
    if (!annotation) {
      throw new Error('Missing safeSearchAnnotation in Google Vision response');
    }

    const categories = ['adult', 'violence', 'racy', 'medical', 'spoof'];
    const labels = [];
    let maxScore = 0;
    for (const cat of categories) {
      const level = String(annotation[cat] || 'UNKNOWN').toUpperCase();
      const score = LIKELIHOOD_SCORE[level] ?? 0;
      if (score >= 0.5 && (cat === 'adult' || cat === 'violence' || cat === 'racy')) {
        labels.push(`${cat}:${level}`);
      }
      if (cat === 'adult' || cat === 'violence') {
        maxScore = Math.max(maxScore, score);
      } else if (cat === 'racy') {
        maxScore = Math.max(maxScore, score * 0.85);
      }
    }

    const verdict = maxScore >= 0.85
      ? MODERATION_STATUS.BLOCKED
      : maxScore >= 0.5
        ? MODERATION_STATUS.FLAGGED
        : MODERATION_STATUS.CLEAN;

    return { verdict, riskScore: Number(maxScore.toFixed(3)), labels, details: JSON.stringify(annotation) };
  }
}

export class SightengineProvider {
  constructor({ apiUser = '', apiSecret = '', fetchImpl = globalThis.fetch } = {}) {
    this.name = 'sightengine';
    this.estimatedCostPerSampleUsd = 0.002;
    this.apiUser = apiUser;
    this.apiSecret = apiSecret;
    this.fetchImpl = fetchImpl;
  }

  async inspect({ imageUrl = null, imageBase64 = null }) {
    if (!this.apiUser || !this.apiSecret) {
      throw new Error('SIGHTENGINE credentials not configured');
    }
    if (!imageUrl && !imageBase64) {
      return { verdict: MODERATION_STATUS.CLEAN, riskScore: 0, labels: [], details: 'NO_IMAGE_PAYLOAD' };
    }
    const form = new URLSearchParams({
      models: 'nudity-2.1,wad,offensive',
      api_user: this.apiUser,
      api_secret: this.apiSecret
    });
    if (imageUrl) form.set('url', imageUrl);
    if (imageBase64 && !imageUrl) form.set('media', imageBase64);

    const res = await this.fetchImpl('https://api.sightengine.com/1.0/check.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      ...UPLOAD_OPTIONS
    });
    if (!res.ok) {
      throw new Error(`Sightengine error: ${res.status}`);
    }
    const data = await res.json();
    const sexualActivity = Number(data?.nudity?.sexual_activity || 0);
    const sexualDisplay = Number(data?.nudity?.sexual_display || 0);
    const violence = Number(data?.violence?.prob || 0);
    const weapon = Number(data?.weapon || 0);
    const riskScore = Math.max(sexualActivity, sexualDisplay, violence, weapon);
    const labels = [];
    if (sexualActivity >= 0.5 || sexualDisplay >= 0.5) labels.push('nudity');
    if (violence >= 0.5) labels.push('violence');
    if (weapon >= 0.5) labels.push('weapon');

    const verdict = riskScore >= 0.85
      ? MODERATION_STATUS.BLOCKED
      : riskScore >= 0.5
        ? MODERATION_STATUS.FLAGGED
        : MODERATION_STATUS.CLEAN;
    return { verdict, riskScore: Number(riskScore.toFixed(3)), labels, details: 'sightengine_v1' };
  }
}

export class OpenAIModerationProvider {
  constructor({ apiKey = '', fetchImpl = globalThis.fetch } = {}) {
    this.name = 'openai_moderation';
    this.estimatedCostPerSampleUsd = 0.0005;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async inspect({ textContent = '', imageUrl = null }) {
    if (!this.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured');
    }
    const inputs = [];
    if (textContent) inputs.push({ type: 'text', text: String(textContent).slice(0, 2000) });
    if (imageUrl) inputs.push({ type: 'image_url', image_url: { url: imageUrl } });
    if (inputs.length === 0) {
      return { verdict: MODERATION_STATUS.CLEAN, riskScore: 0, labels: [], details: 'EMPTY_SAMPLE' };
    }
    const res = await this.fetchImpl('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model: 'omni-moderation-latest', input: inputs }),
      ...UPLOAD_OPTIONS
    });
    if (!res.ok) {
      throw new Error(`OpenAI moderation error: ${res.status}`);
    }
    const data = await res.json();
    const first = data?.results?.[0] || {};
    const scores = Object.values(first.category_scores || {}).map(Number);
    const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
    const labels = Object.entries(first.categories || {})
      .filter(([, flagged]) => Boolean(flagged))
      .map(([cat]) => cat);
    const verdict = first.flagged
      ? (maxScore >= 0.85 ? MODERATION_STATUS.BLOCKED : MODERATION_STATUS.FLAGGED)
      : MODERATION_STATUS.CLEAN;
    return { verdict, riskScore: Number(maxScore.toFixed(3)), labels, details: 'openai_omni_moderation' };
  }
}

export class LocalHeuristicModerationProvider {
  constructor() {
    this.name = 'heuristic_local';
    this.estimatedCostPerSampleUsd = 0;
  }

  async inspect({ textContent = '', imageBase64 = null, clientSignalHint = null }) {
    const combined = `${String(textContent || '')} ${String(clientSignalHint || '')}`.toLowerCase();
    const matched = PROHIBITED_TEXT_SIGNALS.filter((kw) => combined.includes(kw));
    if (matched.length > 0) {
      const critical = matched.some((m) => m.includes('csam') || m.includes('minor') || m.includes('self_harm') || m.includes('porn') || m.includes('إباحي'));
      return {
        verdict: critical ? MODERATION_STATUS.BLOCKED : MODERATION_STATUS.FLAGGED,
        riskScore: critical ? 0.95 : 0.72,
        labels: matched,
        details: 'LOCAL_HEURISTIC_KEYWORD_MATCH'
      };
    }
    // Check image base64 size/sanity only (never fabricates computer vision results)
    if (imageBase64 && String(imageBase64).length > 0) {
      return {
        verdict: MODERATION_STATUS.CLEAN,
        riskScore: 0.05,
        labels: [],
        details: 'LOCAL_HEURISTIC_UNVERIFIED_EXTERNAL_KEY_UNSET'
      };
    }
    // Nothing arrived to look at: no image and no prohibited text. Saying CLEAN here would put a
    // verdict on a row that scored nothing, which is what makes an unchecked room read as checked.
    return {
      verdict: MODERATION_STATUS.CLEAN,
      riskScore: 0,
      labels: [],
      details: 'NO_IMAGE_PAYLOAD'
    };
  }
}

export function resolveModerationProvider({ env = process.env, fetchImpl = globalThis.fetch, customProvider = null } = {}) {
  if (customProvider) return customProvider;
  const preferred = String(env.MODERATION_PROVIDER || '').trim().toLowerCase();
  if (preferred === 'vision_safesearch' || (!preferred && env.GOOGLE_VISION_API_KEY)) {
    return new VisionSafeSearchProvider({ apiKey: env.GOOGLE_VISION_API_KEY || '', fetchImpl });
  }
  if (preferred === 'sightengine' || (!preferred && env.SIGHTENGINE_API_USER && env.SIGHTENGINE_API_SECRET)) {
    return new SightengineProvider({
      apiUser: env.SIGHTENGINE_API_USER || '',
      apiSecret: env.SIGHTENGINE_API_SECRET || '',
      fetchImpl
    });
  }
  if (preferred === 'openai_moderation' || (!preferred && env.OPENAI_API_KEY)) {
    return new OpenAIModerationProvider({ apiKey: env.OPENAI_API_KEY || '', fetchImpl });
  }
  return new LocalHeuristicModerationProvider();
}

/**
 * The extra facts a queue row carries, kept to ids and verdicts. This string is what an admin
 * screen renders, so an image URL or a base64 payload in it would put the content in front of a
 * human reviewer - the one thing the chat-media gate must not do.
 */
function safeContext(sampleContext) {
  const raw = String(sampleContext || '').trim();
  if (!raw) return '';
  if (/https?:|data:|base64/i.test(raw)) return ';CONTEXT_REJECTED';
  return `;${raw.slice(0, 200)}`;
}

export class ModerationService {
  constructor({
    env = process.env,
    fetchImpl = globalThis.fetch,
    provider = null,
    nowProvider = () => Date.now()
  } = {}) {
    this.env = env;
    this.now = nowProvider;
    this.provider = resolveModerationProvider({ env, fetchImpl, customProvider: provider });
    this.dailyBudgetUsd = Math.max(0, Number(env.MODERATION_DAILY_BUDGET_USD ?? 5));
    this.dailyMaxSamples = Math.max(1, Number(env.MODERATION_DAILY_MAX_SAMPLES ?? 3300));
    // The cap above is one number for the whole day and every account shares it, so one account
    // sending frames as fast as the route accepts them could spend it and leave every other live
    // room unchecked for the rest of the day. Each account gets its own share as well.
    this.dailyMaxSamplesPerAccount = Math.max(
      1,
      Number(env.MODERATION_DAILY_MAX_SAMPLES_PER_ACCOUNT ?? 200)
    );
    this.sampleIntervalSeconds = Math.max(10, Number(env.MODERATION_SAMPLE_INTERVAL_SEC ?? 45));
    // A frame the app sends is a downscaled JPEG well under this. The ceiling is the service's own,
    // not the route's body limit, so a larger body limit later cannot silently widen it.
    this.maxImageBytes = Math.max(1024, Number(env.MODERATION_SAMPLE_MAX_IMAGE_BYTES ?? 1_048_576));
    // The bucket a frame URL has to live in. Callers that know the deployment's bucket (the admin
    // bridge) pass it per call; this is the fallback for anything else.
    this.defaultImageBucket = String(env.FIREBASE_STORAGE_BUCKET || '').trim();
  }

  async evaluateAndRecordSample({
    ledger,
    userUid,
    streamId = null,
    sampleType = 'STREAM_FRAME',
    imageBase64 = null,
    imageUrl = null,
    textContent = '',
    clientSignalHint = null,
    // The server's own storage bucket, for the URL rule below. Supplied by the caller that knows it.
    imageBucket = null,
    allowTermination = false,
    // Extra facts for the queue row: ids and verdicts the admin screen needs. Never an image, a URL
    // or a payload, which is why anything that looks like one is dropped instead of shown.
    sampleContext = null
  }) {
    if (!userUid) {
      throw new CallEngineError('MISSING_UID', 'معرف المستخدم مطلوب للفحص الآلي', 400);
    }

    // What the caller supplied, bounded before anything is fetched or decoded: a URL outside the
    // app's own bucket and a payload that is not a real image are both refused here, before the
    // budget is touched and before the provider sees anything.
    assertSampleImagePayload({
      imageUrl,
      imageBase64,
      bucket: imageBucket || this.defaultImageBucket,
      env: this.env,
      maxBytes: this.maxImageBytes
    });

    const nowMs = this.now();
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);
    const usage = await ledger.getModerationDailyUsage(dayKey);
    const estimatedCost = Number(this.provider.estimatedCostPerSampleUsd || 0);

    const budgetExceeded =
      usage.sampleCount >= this.dailyMaxSamples ||
      (this.dailyBudgetUsd > 0 && estimatedCost > 0 && usage.estimatedCostUsd + estimatedCost > this.dailyBudgetUsd);

    // The per-account share of the same cap. Counted only for samples a provider actually scored
    // (see countedAsCoverage below), so an account cannot spend its allowance with empty frames.
    const accountUsage = await ledger.getModerationDailyUsageForUser(dayKey, userUid);
    const accountCapReached = accountUsage.sampleCount >= this.dailyMaxSamplesPerAccount;

    // Text the caller typed is never scored. The caller decides what it says, so a sample that
    // carried it could have any verdict its author wanted - including BLOCKED, which ends the
    // broadcast of whoever it named. A supplied text signal that matches a prohibited term can at
    // most send the sample to a human; text that matches nothing is ignored.
    const callerText = `${String(textContent || '')} ${String(clientSignalHint || '')}`.toLowerCase();
    const textSignalsMatched = PROHIBITED_TEXT_SIGNALS.filter((kw) => callerText.includes(kw));
    const callerTextSupplied = textSignalsMatched.length > 0;

    let result;
    let providerName = this.provider.name || 'unknown';
    let billedCost = estimatedCost;
    let fallbackReason = null;

    if (budgetExceeded || accountCapReached) {
      providerName = 'manual_fallback';
      billedCost = 0;
      fallbackReason = budgetExceeded
        ? 'DAILY_MODERATION_BUDGET_OR_SAMPLE_CAP_REACHED'
        : 'ACCOUNT_MODERATION_SAMPLE_CAP_REACHED';
      result = {
        verdict: MODERATION_STATUS.PENDING_MANUAL_REVIEW,
        riskScore: 0.5,
        labels: ['BUDGET_CAP_FALLBACK'],
        details: fallbackReason
      };
    } else {
      try {
        result = await this.provider.inspect({
          imageBase64,
          imageUrl,
          streamId,
          userUid
        });
      } catch (err) {
        providerName = 'manual_fallback';
        billedCost = 0;
        fallbackReason = `PROVIDER_ERROR:${err?.message || 'UNKNOWN'}`;
        result = {
          verdict: MODERATION_STATUS.PENDING_MANUAL_REVIEW,
          riskScore: 0.5,
          labels: ['PROVIDER_FALLBACK'],
          details: fallbackReason
        };
      }
    }

    // A sample is coverage only when a provider actually annotated something. A budget fallback, a
    // provider error, a frame that carried no payload and the local heuristic (which inspects
    // nothing) all reach the record as a verdict-shaped row, and counting one of them as coverage is
    // how a room nothing is checking reads as checked. The verdict is still recorded - refusing
    // every frame would be worse - but the reason travels with it, so the unsampled view can say
    // "this deployment has no provider key" instead of just "these rooms are unsampled".
    let coverageReason = null;
    if (fallbackReason) {
      if (fallbackReason === 'ACCOUNT_MODERATION_SAMPLE_CAP_REACHED') {
        coverageReason = MODERATION_COVERAGE_REASON.ACCOUNT_CAP;
      } else if (String(fallbackReason).startsWith('PROVIDER_ERROR')) {
        coverageReason = MODERATION_COVERAGE_REASON.PROVIDER_ERROR;
      } else {
        coverageReason = MODERATION_COVERAGE_REASON.BUDGET_CAP;
      }
    } else if (!(imageBase64 || imageUrl) || String(result.details || '') === 'NO_IMAGE_PAYLOAD') {
      // Nothing arrived to look at. Checked before the provider key on purpose: an empty frame in a
      // deployment with no key is still an empty frame, and pointing an operator at a missing key
      // when the cause was an empty payload sends them to the wrong fault.
      coverageReason = MODERATION_COVERAGE_REASON.NO_PAYLOAD;
    } else if (providerName === 'heuristic_local' || providerName === 'manual_fallback') {
      // No provider key: the local heuristic answers CLEAN without looking at the frame.
      coverageReason = MODERATION_COVERAGE_REASON.UNVERIFIED_KEY_UNSET;
    }
    const countedAsCoverage = coverageReason === null;

    let status = result.verdict || MODERATION_STATUS.PENDING_MANUAL_REVIEW;
    const sampleId = `mod_${crypto.randomUUID()}`;
    // Two things have to hold before a verdict may end someone's broadcast: the content that
    // scored was not text the caller typed, and the caller is the host of the stream. Anything
    // else stops at a human instead of ending a broadcast.
    const textDowngraded = callerTextSupplied && status === MODERATION_STATUS.BLOCKED;
    if (callerTextSupplied && status !== MODERATION_STATUS.PENDING_MANUAL_REVIEW) {
      status = MODERATION_STATUS.PENDING_MANUAL_REVIEW;
    }
    const shouldTerminateStream = Boolean(
      streamId && status === MODERATION_STATUS.BLOCKED && allowTermination && !callerTextSupplied
    );
    const actionTaken = shouldTerminateStream
      ? 'AUTO_STOP_STREAM_AND_FLAG'
      : (status === MODERATION_STATUS.FLAGGED || status === MODERATION_STATUS.PENDING_MANUAL_REVIEW)
        ? 'QUEUED_FOR_MANUAL_REVIEW'
        : 'NONE';

    const recorded = await ledger.createModerationSample({
      id: sampleId,
      streamId,
      userUid,
      sampleType,
      provider: providerName,
      status,
      riskScore: Number(result.riskScore || 0),
      labels: Array.isArray(result.labels) ? result.labels : [],
      estimatedCostUsd: billedCost,
      actionTaken,
      details: `${String(result.details || '')}${textDowngraded ? ';CALLER_TEXT_NOT_SCORED' : ''}${safeContext(sampleContext)}`.replace(/^;/, ''),
      dayKey,
      incrementUsage: countedAsCoverage
    });

    return {
      sample: recorded,
      shouldTerminateStream,
      shouldQueueManualReview: status !== MODERATION_STATUS.CLEAN,
      fallbackReason,
      countedAsCoverage,
      coverageReason,
      dailyUsage: await ledger.getModerationDailyUsage(dayKey),
      accountDailyUsage: await ledger.getModerationDailyUsageForUser(dayKey, userUid),
      sampleIntervalSeconds: this.sampleIntervalSeconds
    };
  }
}

/**
 * The sample types a request body may name, and the refusal a body earns.
 *
 * A sample's type decides what an approval of it does, so a row typed with something this route
 * cannot review is a row whose review clears nothing while the queue reads as handled. CHAT_MEDIA
 * is reviewed against the chat and message ids in its details, which only the upload path writes
 * (chatMediaClearance.js), and EMERGENCY_STOP is filed by the emergency-stop route. Those types are
 * refused here rather than coerced to a frame, because a coerced row hides what the caller asked
 * for and files a sample of nothing.
 */
export const CALLER_SAMPLE_TYPES = Object.freeze(['STREAM_FRAME', 'CHAT_TEXT']);

/** What a caller files when the body names no type. */
export const DEFAULT_CALLER_SAMPLE_TYPE = 'STREAM_FRAME';

/** A frame is a frame of a broadcast: with no stream there is nothing for it to be a frame of. */
export const SAMPLE_TYPES_REQUIRING_STREAM = Object.freeze(['STREAM_FRAME']);

/**
 * The type a caller's sample is filed as, or the 400 that refuses it. `sampleStream` is the stream
 * the body named, already resolved to null when it named none.
 */
export function callerSampleTypeFor(rawType, sampleStream) {
  const named = rawType === undefined || rawType === null || rawType === ''
    ? DEFAULT_CALLER_SAMPLE_TYPE
    : String(rawType).trim().toUpperCase();
  if (!CALLER_SAMPLE_TYPES.includes(named)) {
    // The answer names the type it refused: a caller that gets "not allowed" with its own string
    // back can tell a typo from a type this deployment does not take.
    return { refusal: { error: 'SAMPLE_TYPE_NOT_ALLOWED', message: 'نوع العينة هذا لا يُسجَّل من هذا المسار', sampleType: String(rawType) } };
  }
  if (!sampleStream && SAMPLE_TYPES_REQUIRING_STREAM.includes(named)) {
    return { refusal: { error: 'SAMPLE_STREAM_REQUIRED', message: 'عينة الإطار تحتاج بثاً', sampleType: named } };
  }
  return { value: named };
}
