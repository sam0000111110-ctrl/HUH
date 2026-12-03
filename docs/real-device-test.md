# Two-device test checklist

What CI cannot check: whether two real phones actually see each other. The backend tests and the compile checks pass whether or not the app wires a feature to a shared channel, so this script is the only proof that the live features work between two devices.

Run it after the realtime fixes are merged. Two physical Android phones, two different accounts, both signed in and both age-verified with some coins.

Record for each step: pass or fail, a screenshot, and `adb logcat -s Ayer:* FirebaseFirestore:*` if it fails.

## 0. Before you start
- [ ] Both phones on the same backend: the release build points at the deployed https backend, or a debug build with `CALL_BACKEND_URL` set to the same server. Two phones pointing at different backends will never see each other.
- [ ] LiveKit keys are filled on that backend, otherwise calls and streams fail by design (the app shows a failed call instead of a fake connected one).
- [ ] Both accounts have coins (buy the smallest pack, or use the daily bonus).

## 1. Matchmaking and match chat
- [ ] Phone A: join matchmaking. Phone B: join matchmaking with a matching filter.
- [ ] Both phones show a match within a few seconds, with the same partner name.
- [ ] Phone A sends a message. It appears on phone B within a second or two.
- [ ] Phone B replies. It appears on phone A.
- [ ] Both leave. The chat does not reappear for a third account.

## 2. Private chat and paid media
- [ ] A opens B's profile and sends a private message; B receives it.
- [ ] A sends a locked image priced at N coins. On B it appears locked, blurred, with the price, and the image is not visible before paying.
- [ ] B taps unlock. B's balance drops by exactly N, A's earnings rise by N, and the image becomes visible on B.
- [ ] B taps unlock again on the same image: nothing is charged twice.
- [ ] An account with fewer coins than the price taps unlock: it is refused and nothing is revealed.
- [ ] A still sees the image in their own chat.

## 3. Live stream
- [ ] A goes live. B opens the stream from the live list.
- [ ] A's chat message appears on B. B's message appears on A. (Before the fix, each side only saw its own.)
- [ ] B sends a gift. The gift animation shows on both phones, and both balances match the ledger.
- [ ] The viewer list on A shows B's real name, not an invented count.
- [ ] A kicks B. B is removed from the stream on B's own phone within a second.
- [ ] A ends the stream; B's screen leaves the stream.

## 4. Calls
- [ ] A calls B (audio). Both show the call screen, and B's phone rings.
- [ ] Only the caller's balance drops as the minutes pass. The callee's balance does not change.
- [ ] A ends the call. Both return to the previous screen and the call log entry exists on both.
- [ ] With the backend's LiveKit keys removed (or on a build pointed at a backend without them), a call shows failed instead of "connected" and nobody is charged.

## 5. Notifications and deep links
- [ ] With the app in the background, a new private message raises a notification on the receiving phone.
- [ ] Tapping it opens that exact chat, not the last screen that was open.
- [ ] A missed call raises a notification, and tapping it opens the call log.

## 6. Account deletion
- [ ] Delete the account on phone B from Profile.
- [ ] B is signed out and cannot sign in again.
- [ ] On A, B's profile and chats are gone, and the conversation no longer opens.
