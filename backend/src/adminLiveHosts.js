/**
 * The admin live-host picker.
 *
 * Sam decided on 2026-12-08 that the admin route exists and that its list shows the hosts who are
 * live now, with their viewer counts, ordered by viewership, so an admin can choose one and open
 * that host's broadcast. The stream is already live in every entry, so opening it is the action;
 * there is no "start a broadcast for a host who is not live" in this list, and adding one later
 * means adding it here rather than letting a client infer it.
 *
 * The route that serves this is admin-authenticated, permission-checked and behind
 * ADMIN_LIVE_HOST_PICKER_ENABLED, which is off by default.
 */

export const ADMIN_LIVE_HOSTS_DEFAULT_LIMIT = 50;
export const ADMIN_LIVE_HOSTS_MAX_LIMIT = 200;

/** Clamps a client-supplied limit, so one admin screen cannot ask for the whole registry. */
export function adminLiveHostsLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return ADMIN_LIVE_HOSTS_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), ADMIN_LIVE_HOSTS_MAX_LIMIT);
}

/**
 * Live hosts, most-watched first. The ordering is the server's: the same engine that orders the
 * public live list, so the picker cannot disagree with what viewers see.
 */
export function listAdminLiveHosts(realtimeEngine, { limit = ADMIN_LIVE_HOSTS_DEFAULT_LIMIT } = {}) {
  if (!realtimeEngine || typeof realtimeEngine.listLiveStreams !== 'function') {
    throw new Error('listAdminLiveHosts needs a realtime engine with listLiveStreams');
  }
  const streams = realtimeEngine.listLiveStreams() || [];
  const hosts = streams.slice(0, adminLiveHostsLimit(limit)).map((stream) => ({
    uid: stream.hostUid,
    name: stream.hostName || stream.hostUid,
    country: stream.hostCountry || '',
    countryCode: stream.hostCountryCode || '',
    streamId: stream.id,
    roomName: stream.roomName,
    title: stream.title || '',
    category: stream.category || '',
    viewersCount: Number.isFinite(stream.viewersCount) ? stream.viewersCount : 0,
    startedAt: stream.startedAt,
    startedAtMs: stream.startedAtMs,
    // True when the server had no real start time and stamped one: a client that draws an
    // elapsed timer should not draw one for those.
    startedAtEstimated: stream.startedAtEstimated === true
  }));
  return { count: hosts.length, hosts };
}
