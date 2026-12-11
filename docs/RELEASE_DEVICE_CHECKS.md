# Release device checks

Every manual pass the recent fixes need before a release build goes out. Each row names the screen, what to do, and what should happen. None of these can be proven by CI: the unit tests and the R8 build prove the code compiles, not that a phone does the right thing.

Run it on one device in Arabic first, then spot-check the same rows in English. Where a row says twice, refuse the permission twice: Android stops showing the request after the second refusal, and that is exactly the case the fixes were for.

## Permissions

| # | Screen | Do | Expect |
|---|---|---|---|
| 1 | Live, start broadcast | Tap start, deny the camera and microphone | A dialog explains which permission is missing, with a "فتح الإعدادات" action and a retry action |
| 2 | Same dialog | Tap "فتح الإعدادات" | The app's page in the system settings opens |
| 3 | Same dialog | Come back, grant both, start again | The stream opens with camera and microphone |
| 4 | Same dialog | Deny twice, then tap retry | Nothing happens in the system (it stops asking), and "فتح الإعدادات" is the only way forward, which works |
| 5 | Call | Start a video call, deny the microphone | The call screen shows the warning with the settings action under it |
| 6 | Call | Open settings from that action, grant, return | The warning clears and the call has audio |

## Cold start and first run

| # | Screen | Do | Expect |
|---|---|---|---|
| 7 | Splash to home, verified account, network on | Open the app cold | No flash of the age-verification gate; it goes to the main screen |
| 8 | Splash, verified account, network off | Open the app cold with airplane mode | A loading screen, then after about eight seconds the delay message and a sign-out action; no age gate |
| 9 | Same, network back on | Turn airplane mode off | The app continues to the main screen on its own |
| 10 | Live tab, network off | Open Live | The "couldn't load" block with a retry, not the empty state |
| 11 | Same, network back on | Tap retry | The grid fills |
| 12 | Live tab, network on, nothing live | Open Live | The honest empty state with the start-a-stream call to action |
| 13 | New account | Sign in with a fresh Google account | The age-verification gate appears once, submitting works, and after approval the main screen loads |

## Account deletion

| # | Screen | Do | Expect |
|---|---|---|---|
| 14 | Profile, delete account | Tap delete, confirm | The Google account chooser or a silent re-auth, then the account is deleted and the app returns to sign-in |
| 15 | Same, no network | Tap delete, confirm with airplane mode on | A clear message that the server could not be reached, and **nothing** is deleted |
| 16 | Same, after a failed attempt | Turn the network on and retry | The deletion completes |
| 17 | Signed-out state | Try to sign in with the deleted account | Sign-in is refused |
| 18 | Deletion, content check | Delete an account that had chats, then sign in as the other person and refresh the chat | The deleted account's messages and their media are gone. A chat on a stream that still has an open report stays until that review closes |

## Notifications and badges

| # | Screen | Do | Expect |
|---|---|---|---|
| 19 | Notification preview | Receive a message while the app is in the background | The preview is in the device language and does not show a raw key |
| 20 | Ongoing call notification | Start a call, look at the notification | It stays for the whole call and disappears when the call ends |
| 20a | Hang-up from the notification after real process loss | Two phones, a live call. On the caller's phone, lose the process in a way that keeps the foreground-service notification: `adb shell am kill com.aistudio.ayer.live` (a low-memory kill keeps it; use whatever application id the build under test installs), or swipe the app away from recents on a build where the notification survives that | The notification is still there, tapping Hang up ends the call on the other phone, the server session is ENDED (`reason HANGUP_FROM_NOTIFICATION`) and the caller's coins stop being taken. Check the wallet a minute later. Covers the #309 path in `CallForegroundService.kt:221-225`; CI only compiles it |
| 20b | Force Stop, with no action left to tap | Two phones, a live call. On the caller's phone, Settings > Apps > HUH > Force Stop | There is nothing to tap: Android 15 cancels all of the app's pending intents when it enters the stopped state, so the Hang up action is gone, and on Android 13+ a stop from the Task Manager removes the foreground-service notification outright. **Expected today: the call is ended by the server at the max-duration limit, not immediately.** The 15-second server pass (`runSweeperTick` in `backend/src/server.js`) calls `callEngine.sweepStaleCalls` on every tick and that call is not behind a flag: an accepted call is force-ended with `MAX_DURATION_LIMIT` once it reaches `maxCallDurationMinutes`, 30 by default (`backend/src/callEngine.js:52,1333-1340`). The billing catch-up in the same pass (`billActiveCallMinutes({minOverdueMs: 90_000})`) charges each minute the per-call timer missed, so the caller keeps paying for the minutes that pass until then, and not past it. What is flag-gated is the rest: the state-machine sweep (`sweepCallState` returns nothing unless `CALL_RELIABILITY_STATE_MACHINE` is on) and the peer-leave grace (`PEER_LEFT_TIMEOUT`, which needs the `graceHangup` flag for a non-zero grace). So this row passes when the call is gone from the other phone and the wallet stops moving at or before the max duration, and it fails if either is still going after that |
| 21 | Badge widget | Add the widget, receive a message | The count updates without opening the app |
| 22 | Badge names | Open a profile with badges in an Arabic UI, then in an English UI | Arabic UI shows the Arabic badge name, English UI shows the English one, and neither shows a blank chip |
| 22a | Creator leaderboard | Open the profile screen and scroll to the leaderboard card, once as an account the server has ranked and once as an account it has not, and once with the backend unreachable | The rows show the server's positions and scores (compare the top row with `/api/ranks/me` for that account); a ranked account sees "you are #N" with its own position, including when it is below the page; an unranked account sees no position for itself; an unreachable backend shows the retry state, never a row. No follower count and no live badge appear anywhere on the card. Covers #330, whose layout CI only compiles |

## Why 20a and 20b are separate

The earlier 20a asked for a force stop followed by a tap on the ongoing-call notification, and that sequence cannot test what it claimed to test. Two platform behaviours, both from the Android developer documentation:

- Android 15 cancels all of an app's pending intents when it enters the stopped state, which is what a Force Stop puts it in ([Behavior changes: all apps, Android 15](https://developer.android.com/about/versions/15/behavior-changes-all), "Changes to package stopped state"). The Hang up action is a `PendingIntent.getService` (`CallForegroundService.kt:221-225`), so after a Force Stop there is no action to fire.
- On Android 13 and higher, a stop from the Task Manager removes the app from memory and removes the foreground-service notification with it ([Handle user-initiated stopping of apps running foreground services](https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping)), so there is nothing left to tap there either.

20a now uses a process loss that leaves the notification, which is the case the explicit hang-up path was written for. 20b covers the case where no client action is possible and only the server can end the call, and it states the bound the server actually enforces today: the max-duration force-end, 30 minutes by default, plus the billing catch-up that charges any minute the per-call timer missed. It does not depend on the state-machine flag, which is the correction to what I first wrote here.

## Sharing and TalkBack

| # | Screen | Do | Expect |
|---|---|---|---|
| 23 | Profile share | Share your profile | The text opens in the target app with the name and link filled in, in the device language |
| 24 | TalkBack | Turn TalkBack on and walk the main screen, the live list and a chat | Every control is announced in the device language, with no unlabeled buttons |

## Chat media (H104)

| # | Screen | Do | Expect |
|---|---|---|---|
| 25 | Chat photo, sender and receiver | Two accounts in one chat. Send a photo from A, then open the chat as B and keep it open past ten minutes | B sees the photo. In Firestore the message document has `mediaStoragePath` set and no `mediaUri`, so the document no longer carries a token URL. After the signed URL expires, reopening the chat loads the photo again rather than showing a broken image or a permanent error |
| 26 | Same photo, third account | As an account that is not in that chat, try to load the object path directly (the path is visible to anyone who can read the message document in a test project) | Refused. The signed-URL endpoint answers 403, and the object is not readable through Storage either. This is the case the whole change exists for |
| 27 | Paid photo, before and after the charge | Two accounts, a paid photo. Look at the message document before the buyer pays, then after | Before: no readable URL in the document for the buyer. After: the photo loads for the buyer only. Paid delivery is H104b and is not covered by 25 or 26 |
| 59 | Paid photo, delivery failing after the charge | Two accounts, a paid photo, and delivery broken on the server (stop the Storage signer, or point the delivery copy at an object that does not exist). Buy the image, then look at the balance and at the message | The buyer is told the delivery failed and that no extra coins will be taken, the balance on screen is the one in the wallet response rather than the figure from before the charge, and the refund action appears on that message even though it is still locked. Tapping it sends the request and the server's own sentence comes back. With delivery restored, buying again delivers the image and charges nothing more |
| 60 | Paid photo whose seller raised the price | Two accounts, a paid photo. Leave the buyer's chat open on the locked image, then have the seller re-create the protected document with a higher price, then tap unlock | The refusal's sentence appears, and the bubble now shows the new price instead of the old one. Tapping unlock again charges the new price and reveals the image. The balance prompt, when it appears, asks for the new price, never the old one |
## One side goes silent (stateMachine flag on)

| # | Screen | Do | Expect |
|---|---|---|---|
| 28 | One side loses the network mid-call | Two phones, a live call, `CALL_RELIABILITY_STATE_MACHINE=true` on the server. On the callee's phone turn airplane mode on and leave it | Within about two minutes the call ends on the caller's phone with the lost-connection reason rather than a generic end, the caller's coins stop being taken at the silence mark and not later, and the server log carries `call_participant_silent` with the silent uid, the last heartbeat time and the client's last failure if it sent one |
| 29 | The same, with the caller going silent | Mirror of 28 with airplane mode on the caller's phone | Same ending and same log line, and the charge stops at the mark |
| 30 | Both sides healthy | A ten-minute call with both phones on the network the whole time | No `call_participant_silent` line, and the call ends only when someone hangs up |

## Recovery ladder (`CALL_RELIABILITY_RECOVERY_LADDER=true`)

| # | Screen | Do | Expect |
|---|---|---|---|
| 32 | Call, two phones, ladder on | A live call. On one phone turn airplane mode on for about 30 seconds, then off | The call comes back on both phones without re-dialling: the backend log shows `POST /api/calls/:id/reconnect-token`, and the screen goes from "reconnecting" back to the call. With the flag off the call ends instead, as it does today |
| 33 | Same, network never returns | Leave airplane mode on past the ladder's stages | The call ends with `RECOVERY_EXHAUSTED` and the other side sees it end. It does not sit on "reconnecting" for ever, which is what happened before this change |
| 34 | Same, with the flag off | Repeat 32 on a build talking to a server with the flag off | Behaviour is exactly what it was before: the SDK's own reconnect either works or the call ends. This is the row that proves the flag is a switch |

## Live stream rejoin (`CALL_RELIABILITY_STREAM_CLIENT_RECOVERY=true`, `CALL_RELIABILITY_STREAM_TOKEN_REFRESH=true`)

| # | Screen | Do | Expect |
|---|---|---|---|
| 35 | Viewer, network blip | Watch a live room. On the viewer's phone turn airplane mode on for about 20 seconds, then off | The room comes back on its own: a "reconnecting" notice, then the restored notice, and the video resumes. The backend log shows `POST /api/streams/<id>/token` |
| 36 | Viewer, network never returns | Leave airplane mode on | After two attempts the app says the room could not be reached (`vm_stream_room_connect_failed`) instead of sitting on the connecting screen for ever |
| 37 | Host, own publish drops | Host a stream, then drop the host's network for about 20 seconds | The host's own screen says it is reconnecting and then that it is back, and the viewers keep the room. With the flags off, none of the notices appear and the room behaves as it does today |

## Host broadcast in the background (`CALL_RELIABILITY_STREAM_FOREGROUND=true`)

| # | Screen | Do | Expect |
|---|---|---|---|
| 38 | Host leaves the app mid-broadcast | Host a stream with the flag on, then press home and leave the phone for two minutes. Watch from a second phone | The second phone keeps the video and the audio the whole time. The host's phone shows an ongoing "you are live" notification with a Stop action, and pulling the notification down does not remove it |
| 39 | Stop from the notification | While broadcasting in the background, tap Stop in the notification | The broadcast ends for the viewers too, the notification disappears, and the app shows the same state as a stop from the app. This is the row that proves both stops are one path |
| 40 | Flag off | Repeat 38 on a build talking to a server with the flag off | No notification is posted and nothing changes from today: the broadcast behaves exactly as it did before this change |

## Host stops publishing (`CALL_RELIABILITY_STREAM_HEARTBEAT=true`, app build that sends beats)

| # | Screen | Do | Expect |
|---|---|---|---|
| 41 | Host's app loses the camera mid-broadcast | Host a stream with both flags on, then revoke the camera permission from settings while broadcasting | Within about 30 seconds the broadcast ends for the viewers, and when the host returns to the app it says the publish stopped with the lost-heartbeat reason instead of showing a live room that nobody can see |
| 42 | Healthy broadcast | A ten-minute broadcast with both flags on and nothing touched | No stream ends, and the server log carries no `HOST_HEARTBEAT_LOST` line. This is the row that proves the window is not too short for a normal phone |
| 43 | Flag off | Repeat 41 on a build talking to a server with `streamHeartbeat` off | Nothing changes from today: no beats are sent, no stream is ended by the sweeper, and the room behaves exactly as it did before this change |
| 44 | App half: the beat is real | Host a broadcast with `streamHeartbeat` on and leave it running for two minutes, watching the backend log | A `POST /api/streams/<id>/heartbeat` about every three seconds, the stream never ends, and the host's screen keeps showing the live room. With the flag off there is no such line at all |
| 45 | App half: the host is told when the beat is refused | Host a broadcast with the flag on, then have the server end that stream from the admin path while the phone still shows it | Within about three seconds the app closes the room and says the broadcast ended because the app stopped sending (`vm_stream_publish_stopped`), instead of leaving a live room that nobody can see |

## Report submission (H97)

| # | Screen | Do | Expect |
|---|---|---|---|
| 31 | Live room, report dialog | Open a live room, tap report, choose a reason, then tap submit twice within one frame - two fingers on the button, or a fast double tap. Repeat once with the network throttled so the submission stays in flight | One submission: one spinner, one "sent" state, and exactly one report in the moderation queue for that room, reason and reporter. Two submissions is the failure. Covers the #380 ordering fix (`LiveStreamReportDialog.kt`, `isSubmitting` set before `scope.launch`). CI cannot reproduce this: the compose test harness runs the click's coroutine inline on the main thread, so the window between the tap and the coroutine starting does not exist there |

## Call controls and rendering after the LiveKit renderer port

These four follow the renderer port that removed the Google WebRTC (`org.webrtc`) renderer from the call screen. CI can prove the code compiles and the unit tests pass; none of it can prove a camera, a microphone or a torch behaves on a phone.

| # | Screen | Do | Expect |
|---|---|---|---|
| 46 | Video call, microphone button | Start a video call to a second phone, mute from this side, speak, then unmute and speak again | The other side hears nothing while muted and hears you within a second of unmuting. The button's own state matches what the other side hears: muted means silent, not "icon changed" |
| 47 | Video call, switch camera | On a phone with both cameras, tap the switch control three times, waiting for the preview to settle between taps | The preview flips each time and the other side sees the same camera the preview shows. Three taps leave the front camera selected, not a stuck or blank frame |
| 48 | Video call, torch, during the call | During an active video call, in both directions (you calling, and you answering), with the back camera selected: turn the torch on, then off, then turn it on again and switch to the front camera while it is lit. Then end the call with the torch on | The torch lights and goes out on the back camera during the call, switching to the front camera turns it off rather than leaving it lit or leaving the button stuck on, and ending the call leaves it off. Toggling it before joining a call does not test this: the camera is only held by the LiveKit capturer once the call is live, which is when a torch request can fail with CAMERA_IN_USE |
| 49 | Video call, both directions | A video call in each direction, one on Wi-Fi and one on mobile data, watching the full-screen remote view and the small local view for 60 seconds each | Both views show live video, the local view is mirrored as before, and neither view is a blank or frozen frame. This is the check that the LiveKit renderer really replaced the old one on the shipped path, not just in a build that compiles |

| 50 | Video call, camera switch double tap | During a live video call, tap the camera switch twice as fast as you can, then once more after a second | Exactly one flip per settled tap: two fast taps leave the camera facing one way with the preview matching, not two flips or a frozen frame. The in-flight guard is what rejects the second tap, and after the WebRTC port a JVM test can no longer hold a switch open to prove it, so this is the only place it is checked |

## Earnings: the reserved payout line

| # | Screen | Do | Expect |
|---|---|---|---|
| 51 | Profile, agency card, the reserved line | As a host with a withdrawal in progress, open the profile and read the agency card. Then, as a host with nothing reserved, open the same card | With something reserved, a line under the personal earnings reads "محجوز للسحب: N" and N is the amount the payout screen is holding back. With nothing reserved the line is absent, not shown as zero. The balance above it comes from the same wallet response, so the reserved amount can never look larger than the balance |
| 52 | Admin dashboard, payouts queue | As an admin with payout review rights, open a request that is still pending review, then one that is already approved | The pending row offers اعتماد and رفض فقط, with no way to mark it paid. After approving, the same row shows the bank reference field and تأكيد الصرف. If a paid submit is refused, the server's own reason appears as the notice rather than a generic failure. The same holds when اعتماد is refused because the host's wallet carries a debt: the notice is the server's debt message, not a generic failure |

## One name for the profile

| # | Screen | Do | Expect |
|---|---|---|---|
| 53 | Profile, rename then a wallet refresh | Rename the profile (Profile, edit, save), then open the profile so the wallet stats refresh, then post in a live stream chat and start a call to a second phone | The new name is still there after the refresh, the stream message is accepted instead of refused by the rules, and the call carries the new name so the other phone shows it. Before the fix the refresh put the old name back into the local row and both posts carried a name the users document did not hold |

| 54 | Earnings screen, the non-withdrawable line | As a host whose earnings include gifts paid with free coins, open the earnings screen with payouts enabled. Then, as a host with none of that kind, open the same screen | With a non-zero figure, one secondary grey line sits under the withdrawable balance and reads من إجمالي أرباحك، X نقطة من هدايا مدفوعة بنقاط مجانية، للاستهلاك فقط وغير قابلة للسحب. The withdrawable number above it is unchanged and stays the only actionable figure. With none of that kind the line is absent, never shown as zero. Both figures come from the same wallet response, so the line can never describe more than the earnings it is drawn from |
| 55 | Paid media revoked after a refund | As a buyer, unlock a paid image, then have the refund approved on the server. Pull the chat again, then force-stop the app and reopen it. Then look at the same message from the seller account | The buyer sees one neutral grey placeholder reading لم يعد هذا المحتوى متاحاً instead of the image, on the first pull and again after the restart, with no unlock button, no refund button and no report link. The seller still sees their own image unchanged. A message the buyer never unlocked and a message that was not refunded are both unchanged Then, on the server side, confirm the delivered copies under delivered_paid for that message are actually gone and the old URL no longer resolves: CI proves the deletion logic against a fake bridge, not against real Storage, so this is the only place that claim gets checked. |
| 58 | Gift line and the name it posts under | As a viewer, send a gift in a live stream. Then, with your own profile document deliberately cleared of displayName on the server, try to send another gift | The first gift charges, plays the animation and posts the gift line in the stream chat with the name from the profile document. The second is refused before any coins move, with the message that the account name could not be verified, and the balance on screen is unchanged |
| 56 | Call invitation name | As a caller whose profile document carries a displayName, call a friend from a match card or a chat. Then, with the profile document deliberately cleared of displayName on the server, try the same call | The first call rings on the callee phone and shows the caller name from the profile document, not a stale local one. The second shows the call-ended message on the caller screen within a second or two and never leaves a ringing screen; the callee phone does not ring |
| 57 | Friends list preview line | As A, send a friend a text message, then a voice note, then a paid image, and open the friends list after each. Then send a message from B to A and look at A list | A row for B shows the text just sent, then a microphone marker, then a lock marker, in place of the friendship-accepted line, without a pull-to-refresh. B row for A shows the same after B sends. The status, the name and the other person row are unchanged, and a message that failed to send changes nothing |

## Incoming call ringtone (`setOnlyAlertOnce`)

| # | Screen | Do | Expect |
|---|---|---|---|
| 61 | Incoming call, two phones | Place a call and let it ring. From the caller side, tap call again so the invite repeats | The ringtone does not restart, and a locked device does not bring the incoming-call screen forward a second time. In code the re-alert is suppressed by `setOnlyAlertOnce` (`app/src/main/java/com/example/util/AyerNotificationManager.kt:407`) and pinned by a Robolectric test; this row is the device proof it does not have yet (H243) |

## What this list does not cover

- The four locale passes (RTL mirroring, long German and Russian strings, truncation) are in `docs/LOCALE_DEVICE_CHECKLIST.md`.
- Anything that needs two devices: call audio and video quality, reconnection, and the other person's view of a deleted account.
- Payments: a real Play purchase needs a licence-testing account and a signed build, and is in `docs/PURCHASABLES.md`.
