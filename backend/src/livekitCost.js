/**
 * What a minute of LiveKit costs, and the publish caps that are supposed to bound it.
 *
 * Why this file exists: LiveKit is the largest single cost in the product and nothing in the repo
 * measured or bounded it. `docs/VETERAN_PRACTICES_AUDIT.md` row 32 put a peak hour at about
 * USD 100, of which about USD 70 is downstream bandwidth, and the plan's 1,000-connection ceiling
 * is exactly the launch target. A number that size needs two things: a cap on what a client is
 * allowed to publish, and a metric that says what the cap is worth.
 *
 * **What is arithmetic and what is measured.** The prices below are LiveKit's published rates, not
 * a bill from this account, and the resolution saving is bitrate arithmetic, not a measurement on a
 * live deployment. Every number here is `calculated` in the audit's sense, and the docs say so:
 * `docs/LIVEKIT_COST.md`. Nothing in this file has been exercised against LiveKit Cloud.
 *
 * **What the SFU does and does not enforce.** A publish cap cannot be enforced by LiveKit itself:
 * resolution and bitrate are chosen by the publisher's SDK (`TrackPublishOptions`), the token has
 * no field for them (the grants are room permissions only), and the room configuration a token can
 * carry has `max_participants` and timeouts but no video encoding. Server-side enforcement of
 * publish quality is an open feature request upstream (livekit/livekit#4295). So the cap this file
 * produces is issued by the server, which is the part that matters for the cost model - the client
 * no longer picks its own number - and compliance is measured from the provider's own webhook
 * (`track_published` carries the published width and height), which is what
 * `livekit_publish_cap_exceeded_total` counts. A modified client can publish above the cap; it
 * cannot do so without the counter noticing.
 *
 * The caps are off unless `LIVEKIT_COST_CAPS_ENABLED` is on. Off, every token is minted exactly as
 * before: no `publishCap` key, nothing added to the room.
 */

/** The switch. Off means every token is byte-for-byte the token this repo minted before. */
export const LIVEKIT_COST_CAPS_ENABLED = 'LIVEKIT_COST_CAPS_ENABLED';

/**
 * The publish caps, per room kind.
 *
 * `call` is a 1:1 call and `match` is a random-chat pair: both are two people looking at each
 * other, so both get the same 540p ceiling. `stream` is a broadcast with an audience, where the
 * host's face is the product and 720p is the resolution the cost model already assumed - it only
 * bites a host publishing above 720p today.
 *
 * `maxBitrateBps` is the cap on the camera's own encoding, which is what the downstream bandwidth
 * is made of. The audit's model: 720p at about 1.5 Mbps, so 540p at about 0.9 Mbps, which is where
 * its "about USD 71/hour instead of about USD 100" comes from. Audio is not capped here: it is
 * 32 kbps in the same model, about 2% of the bill, and a call whose voice is degraded to save
 * bandwidth is a worse product for no money.
 */
export const PUBLISH_CAPS = Object.freeze({
  call: Object.freeze({ maxWidth: 960, maxHeight: 540, maxBitrateBps: 900_000, maxFramerate: 30 }),
  match: Object.freeze({ maxWidth: 960, maxHeight: 540, maxBitrateBps: 900_000, maxFramerate: 30 }),
  stream: Object.freeze({ maxWidth: 1280, maxHeight: 720, maxBitrateBps: 1_500_000, maxFramerate: 30 })
});

/**
 * LiveKit Cloud, Ship plan, published rates on 19 December 2026 (`livekit.com/pricing`, copied
 * into `docs/VETERAN_PRACTICES_AUDIT.md` Appendix A). The included allowances are here for the
 * documentation, not for the arithmetic: the cost estimate is the gross usage cost at these rates,
 * which is the number an operator can compare against a threshold without also modelling a billing
 * cycle.
 */
export const LIVEKIT_PRICES = Object.freeze({
  planMonthlyUsd: 50,
  includedParticipantMinutes: 150_000,
  includedDownstreamGb: 250,
  participantMinuteUsd: 0.0005,
  downstreamGbUsd: 0.12
});

/**
 * What one connected participant downloads, per room kind, when the cap is off. These are the
 * audit's model numbers (`Appendix A`): 1.0 Mbps received per participant in a 1:1 call, and a
 * full-screen viewer at 1.5 Mbps on a stream.
 */
export const BASELINE_DOWNSTREAM_BPS = Object.freeze({
  call: 1_000_000,
  match: 1_000_000,
  stream: 1_500_000
});

/** How often the meter samples the in-memory room state. A minute is the billing granularity. */
export const COST_SAMPLE_INTERVAL_MS = 60_000;

function parseBoolFlag(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return defaultValue;
}

/**
 * The resolved cost configuration. One flag decides the caps; the prices are constants so an
 * operator cannot accidentally price the alert out of usefulness with a typo in an environment
 * variable.
 */
export function resolveLiveKitCostConfig(env = process.env) {
  return {
    capsEnabled: parseBoolFlag(env?.LIVEKIT_COST_CAPS_ENABLED, false),
    caps: {
      call: { ...PUBLISH_CAPS.call },
      match: { ...PUBLISH_CAPS.match },
      stream: { ...PUBLISH_CAPS.stream }
    },
    prices: { ...LIVEKIT_PRICES },
    baselineDownstreamBps: { ...BASELINE_DOWNSTREAM_BPS },
    sampleIntervalMs: COST_SAMPLE_INTERVAL_MS
  };
}

/**
 * The cap for one room kind, or null when the flag is off. Null is the whole flag-off contract:
 * callers pass it straight through to the token and nothing is added.
 */
export function publishCapFor(kind, config) {
  if (!config || !config.capsEnabled) return null;
  const cap = config.caps?.[kind];
  return cap ? { ...cap } : null;
}

/**
 * The token metadata for a participant, with the cap in it when there is one.
 *
 * The cap rides `metadata` because that is the one part of the token LiveKit hands to the client
 * and echoes in its own participant records: the app reads its own `publishCap` from there instead
 * of carrying a constant, and the provider's participant view agrees with what this server issued.
 * A null cap returns the metadata object untouched, so the flag-off token is the token from before.
 */
export function withPublishCap(metadata, cap) {
  if (!cap) return metadata;
  return { ...(metadata || {}), publishCap: { ...cap } };
}

/**
 * Did a published track come out above the cap? Returns the observed size when it did, else null.
 *
 * The provider's `track_published` webhook carries the width and height it accepted, so this is a
 * measurement of what is actually being published rather than a reading of what was asked for. A
 * track with no reported size is not a breach: the field is absent on audio and on some codecs, and
 * counting "unknown" as "too big" would make the counter useless.
 */
export function publishCapBreach(cap, track) {
  if (!cap || !track) return null;
  const width = Number(track.width);
  const height = Number(track.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (width <= cap.maxWidth && height <= cap.maxHeight) return null;
  return { width, height };
}

/**
 * Downstream bits per second that one receiving participant costs for this kind of room.
 *
 * With the cap on, the cap is the ceiling on what the publisher sends, so a receiver cannot be
 * sent more than that - except on a call, where the audit's model has a participant receiving
 * 1.0 Mbps against a 0.9 Mbps publish cap. The smaller of the two is the honest answer, which
 * means the call cap saves less in this model than a naive cap-for-cap swap would claim.
 */
export function downstreamBpsFor(kind, config) {
  const baseline = Number(config?.baselineDownstreamBps?.[kind]) || 0;
  const cap = publishCapFor(kind, config);
  if (!cap) return baseline;
  return Math.min(baseline, Number(cap.maxBitrateBps) || baseline);
}

/**
 * USD for an amount of usage. Participant minutes and downstream bytes are priced separately
 * because that is how the vendor prices them; the plan's monthly fee is not included, because it
 * is paid whether or not anyone calls.
 */
export function estimateCostUsd({ participantSeconds = 0, downstreamBytes = 0, prices = LIVEKIT_PRICES } = {}) {
  const minutes = Math.max(0, Number(participantSeconds) || 0) / 60;
  const gb = Math.max(0, Number(downstreamBytes) || 0) / (1024 * 1024 * 1024);
  return minutes * prices.participantMinuteUsd + gb * prices.downstreamGbUsd;
}
