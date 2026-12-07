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
| 18 | Deletion, content check | Delete an account that had chats, then sign in as the other person | The messages are still there. This is the known gap: it changes only when the retention decision lands |

## Notifications and badges

| # | Screen | Do | Expect |
|---|---|---|---|
| 19 | Notification preview | Receive a message while the app is in the background | The preview is in the device language and does not show a raw key |
| 20 | Ongoing call notification | Start a call, look at the notification | It stays for the whole call and disappears when the call ends |
| 20a | Hang-up from the notification after a process kill | Two phones, a live call. On the caller's phone force-stop the app (or swipe it away and let Android kill it), then tap Hang up in the ongoing-call notification | The notification goes away, the call ends on the other phone, the server session is ENDED (`reason HANGUP_FROM_NOTIFICATION`) and the caller's coins stop being taken. Check the wallet a minute later. Covers the #309 path in `CallForegroundService.kt`; CI only compiles it |
| 21 | Badge widget | Add the widget, receive a message | The count updates without opening the app |
| 22 | Badge names | Open a profile with badges in an Arabic UI, then in an English UI | Arabic UI shows the Arabic badge name, English UI shows the English one, and neither shows a blank chip |
| 22a | Creator leaderboard | Open the profile screen and scroll to the leaderboard card, once as an account the server has ranked and once as an account it has not, and once with the backend unreachable | The rows show the server's positions and scores (compare the top row with `/api/ranks/me` for that account); a ranked account sees "you are #N" with its own position, including when it is below the page; an unranked account sees no position for itself; an unreachable backend shows the retry state, never a row. No follower count and no live badge appear anywhere on the card. Covers #330, whose layout CI only compiles |

## Sharing and TalkBack

| # | Screen | Do | Expect |
|---|---|---|---|
| 23 | Profile share | Share your profile | The text opens in the target app with the name and link filled in, in the device language |
| 24 | TalkBack | Turn TalkBack on and walk the main screen, the live list and a chat | Every control is announced in the device language, with no unlabeled buttons |

## What this list does not cover

- The four locale passes (RTL mirroring, long German and Russian strings, truncation) are in `docs/LOCALE_DEVICE_CHECKLIST.md`.
- Anything that needs two devices: call audio and video quality, reconnection, and the other person's view of a deleted account.
- Payments: a real Play purchase needs a licence-testing account and a signed build, and is in `docs/PURCHASABLES.md`.
