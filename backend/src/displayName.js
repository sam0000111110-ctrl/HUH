/**
 * Display names: one cap, and the difference between a name being set and a name being attached.
 *
 * A display name is drawn on other people's screens - the match screen, the call screen, the stream
 * header, the gift line - so its length is a cost every one of those clients pays, and it is one of
 * the things a viewer reads when deciding who they are looking at. Two rules follow, and both are
 * here so there is one number and one sentence rather than a copy per route.
 *
 * The cap is 80 characters. That is not a new number: the app already applies it to its own saves
 * (FirestoreChatService.updateUserProfileFields and updateUserProfileFieldsPartial both
 * `.take(80)`), and the profile create rule enforces `size() <= 80`. The update path had no cap at
 * all, so a name of any size could be stored and then drawn by every client that rendered it.
 *
 * A value over the cap is refused, never cut. The app draws the stored name, so a silent truncation
 * would show the person a name they did not choose while a different one is on record - the two
 * sides would disagree and neither would say so.
 *
 * The second rule is not a length rule: a route that accepts a name in the request body has to
 * decide whether that name is the caller's own being set (a save, where the body is the point) or a
 * name attached to something else the caller is publishing (a room, a queue entry, a line in a
 * chat). For the second kind the name comes from the account, never from the body - the call route
 * has always taken callerName from the account for exactly this reason, and the stream route and
 * the match queue now do the same.
 */

import { CallEngineError } from './callEngine.js';

export const DISPLAY_NAME_MAX_LENGTH = 80;

/** A name the server already trusts - a token claim, a profile document - cut to the cap. */
export function capDisplayName(value) {
  return String(value || '').trim().slice(0, DISPLAY_NAME_MAX_LENGTH);
}

/** A name out of a request body: trimmed, or refused when it is longer than a client can render. */
export function readDisplayName(raw) {
  const name = String(raw || '').trim();
  if (name.length > DISPLAY_NAME_MAX_LENGTH) {
    throw new CallEngineError(
      'DISPLAY_NAME_TOO_LONG',
      `الاسم أطول من المسموح (${DISPLAY_NAME_MAX_LENGTH} حرفاً كحد أقصى).`,
      400,
      { maxLength: DISPLAY_NAME_MAX_LENGTH }
    );
  }
  return name;
}
