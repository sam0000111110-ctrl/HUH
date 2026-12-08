# Locale device checklist

What this is: the steps to confirm the ten-locale work on a real phone. CI compiles the app and
checks that the locale files agree with each other; it cannot see a single pixel, a notification
preview or what TalkBack says. This file covers that gap.

How to use it:

1. One locale per pass. Minimum: Arabic, English, German, Russian. Add Hindi, Indonesian,
   Portuguese, Spanish or Turkish when you have time.
2. Run the passes in that order: Arabic first as the baseline, because Arabic is the default
   resource set and every other locale is compared against it.
3. Tick each step, or write the step number and the screen in the notes at the bottom. A failed
   step names the screen it came from, so the fix has an address.
4. Do not fix anything during a pass. Finish the pass, then fix.

Changing the language:

- Android 13 and newer: Settings, Apps, HUH, Language, pick the language. This is the per-app
  picker and it does not change the rest of the phone.
- Older Android: change the device language, because the app follows the system locale.

Record which phone and which Android version you used, since notification and channel behaviour
differs between versions.

---

## Pass 1 - Arabic (baseline)

Nothing here should have changed. This pass proves the refactor did not move Arabic text.

- [ ] 1. Open the app. Correct: the match tab is selected, every tab label is Arabic, the top bar
      reads right to left, and the tab row is mirrored (match tab on the right).
- [ ] 2. Tap each tab in order: match, live, wallet, agency, profile. Correct: all five open, no
      crash, no blank screen.
- [ ] 3. Profile tab, top card. Correct: name, rank badge and the live-badge card are all Arabic,
      the badge card shows "شارة البث المباشر" and a badge name in Arabic.
- [ ] 4. Profile tab, daily missions card. Correct: title, subtitle, the "x / y مكتمل" counter,
      the progress label and each mission's title, description and unit are Arabic, and the claim
      button reads "استلام +N 🎁" or "متوقف مؤقتاً".
- [ ] 5. Profile tab, settings, privacy selectors. Correct: the three visibility chips and the four
      message options with their descriptions are Arabic.
- [ ] 6. Profile tab, share button. Correct: the share sheet opens with an Arabic multi-line text:
      title line, separator, name, level, rank, country, points, streak, invite code, then the
      invite line and the ayer.app link. Line order matches the block above.
- [ ] 7. Wallet tab. Correct: coin packages show prices, the popular package shows "الأكثر طلباً",
      and the VIP block shows the plan title, "عضويتك فعّالة حتى ..." or the coins-per-period line.
- [ ] 8. Live tab. Correct: category chips are Arabic, the gift tray shows gift names in Arabic,
      and sending a gift shows the overlay with the gift name and "مُهداة من: ...".
- [ ] 9. Match tab. Correct: the chat-type chip reads "فيديو" / "صوت" / "كتابة", and the connecting
      screen shows the type label in Arabic.
- [ ] 10. Trigger a push notification (or wait for one). Correct: title and body are Arabic; if the
      payload had no title, the fallback is Arabic ("إشعار جديد من تطبيق Ayer" and similar).
- [ ] 11. Start a call, then background the app. Correct: the ongoing-call notification shows the
      Arabic call label, "اضغط للعودة إلى شاشة المكالمة", and the "إنهاء المكالمة" action.
- [ ] 12. Turn TalkBack on, then visit the top bar. Correct: the logo, search and close-search icons
      are announced in Arabic.

## Pass 2 - English

- [ ] 13. Repeat steps 1 to 12 with English. Every string above should be English, including the
      fallbacks in steps 10 and 11 and the TalkBack labels in step 12.
- [ ] 14. Layout direction. Correct: the UI is left to right, the tab row is not mirrored, and no
      screen still looks right-aligned or reversed.
- [ ] 15. Badge names. Correct: the live-badge card shows the English badge name where the server
      has one. If a badge shows an Arabic name in English, the server had no English name for it;
      note which badge, that is the documented fallback and not a bug.

## Pass 3 - German

- [ ] 16. Repeat steps 1 to 12 with German.
- [ ] 17. Long strings. Correct: on the settings privacy chips, the mission card, the VIP block and
      the call notification, German text either wraps to a second line or is ellipsized with "…",
      never cut mid-word with no ellipsis, never overlapping the next element, never pushed off
      screen.
- [ ] 18. Buttons. Correct: the claim button and the subscribe button still show their full label or
      a clean ellipsis, and the button does not grow taller than its row.

## Pass 4 - Russian

- [ ] 19. Repeat steps 1 to 12 with Russian.
- [ ] 20. Long strings, same checks as step 17 and 18. Russian is the second-longest locale, so it
      catches most of the wrapping problems.

---

## Notifications, per locale

These are easy to miss because they are outside the app.

- [ ] 21. Push notification, app in background. Correct: title and body in the device language.
- [ ] 22. Push notification, app killed. Correct: same text, and tapping it opens the right screen.
- [ ] 23. Ongoing call notification. Correct: the call label, the tap-to-return line and the
      hang-up action are in the device language.
- [ ] 24. System settings, Apps, HUH, Notifications, the call channel. Correct: the channel name and
      description are in the device language on a fresh install. Known limitation: a channel keeps
      the name it was created with, so a phone that already had the app keeps the Arabic channel
      name. That is expected, not a bug.

## Accessibility, per locale

- [ ] 25. TalkBack on, top bar. Correct: the logo, search and close-search icons are announced in
      the device language.
- [ ] 26. TalkBack on, match tab. Correct: the chat-type chip is announced with the localized type.
- [ ] 27. TalkBack on, profile tab. Correct: the rank badge and badge card are announced readably,
      with no "Lv." read as letters and no emoji announced as garbage.

## Profile share text, per locale

- [ ] 28. Share the profile. Correct: the pasted text is in the device language, all nine values are
      filled (no empty line, no literal `%1$s`), the separator line is intact, and the link is the
      profile URL.
- [ ] 29. Share from a profile with no agency level. Correct: the rank line shows the translated
      starter badge instead of a blank.

## Badge names, both directions

- [ ] 30. Arabic UI: the badge name is Arabic.
- [ ] 31. English UI: the badge name is English where the server sent one.
- [ ] 32. English UI, badge with no English name: the name falls back to Arabic rather than blank.

## Sign-out, notifications and the money gate

These steps cover what a unit test cannot: a real keystore, a real Firebase session, a real
notification tray. Run them on a device that has had the app installed before, not a fresh one.

- [ ] 33. Sign in, open several chat photos so they are cached, then sign out and sign in as a
      different account. Correct: the first account's photos are not shown from cache, and right
      after sign-out the app's `cache/image_cache` directory is empty (`adb shell run-as <pkg> ls
      cache/image_cache`).
- [ ] 34. Turn airplane mode on, then sign out. Correct: sign-out finishes within a few seconds and
      returns to the sign-in screen; it does not hang waiting for a push registration.
- [ ] 35. With the app signed out, send a message to that account from another phone. Correct: no
      notification appears and no message preview is shown. Restart the app and send another one:
      still nothing.
- [ ] 36. Sign back in as the same account and send a message from another phone. Correct:
      notifications work again, with no reinstall.
- [ ] 37. On an account that has not passed +18 verification, tap a wallet action and a host
      application. Correct: the age gate appears with the server's own message, not a generic
      "something went wrong"; once verification is approved, the same action works without a
      restart.
- [ ] 38. Signed in, with the network off for a few minutes, tap a wallet action. Correct: the app
      says it cannot reach the server and offers a retry; when the network returns, the action
      succeeds without a restart. This is the App Check path - a device that cannot get an
      integrity verdict now fails the call instead of sending it unattested.
- [ ] 39. Start a broadcast with the camera off, then turn the camera on. Correct: the host sees
      the notice that stream checks have not started, and the sampler attaches by itself when the
      camera comes on, without restarting the stream.

- [ ] 40. In a live room, send the same gift twice inside three seconds (the red rose, then the
      red rose again). Correct: both sends play the sound and both draw their own confetti burst
      and hero animation; the second send is not silent and does not reuse the first burst. This
      is the only check that covers the overlay's per-send keying - the ids exist in the model and
      a unit test cannot see whether Compose restarts the effect, so it has to be watched on a
      device. If the second send is silent, the overlay is keying on the gift rather than the send.

---

## Recording results

| Pass | Phone / Android | Sections passed | Failed step numbers | Notes |
|---|---|---|---|---|
| Arabic |  |  |  |  |
| English |  |  |  |  |
| German |  |  |  |  |
| Russian |  |  |  |  |

A failed step is reported with its number and the screen in the step, so the fix does not need a
second conversation about where it was.
