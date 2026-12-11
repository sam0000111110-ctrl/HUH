# Content rating, foreground services and other Play declarations

Status: **draft answers for the owner to enter in Play Console.** Not legal advice. The content rating is produced by the IARC questionnaire in the console; the answers below are what the code supports, and the two marked `OWNER DECISION` change the rating if they go the other way. Evidence is in `evidence-notes.md`.

## 1. Before the questionnaire: category

The console asks you to pick a category first, and the category decides which questions follow. Pick **Social networking / communication**: the app's main loop is people talking to each other, in private chat, in calls and in live streams. Picking "utility" or "productivity" would produce a shorter questionnaire and a rating that the first reviewer to open the app would reject.

## 2. Questionnaire answers

| Section | Answer | Why the code supports it |
|---|---|---|
| Violence | **No** for content the app itself provides. Users can post violent images or stream violence, and that is covered by the user-generated-content answer below | nothing in the app depicts violence; chat, stream chat, images, paid media and stream video are all user content |
| Sexual content and nudity | **Yes.** Users can send images and video to each other in private chat, and nothing in the app stops them sending sexual content: an image in private chat is not checked at all, a paid image is acted on only when someone reports it, and the one automated check runs on live stream frames | no image filter exists on the private chat path; paid media moderation is report-driven; the sampler covers stream frames only |
| Language | **Yes**, users can swear: chat and stream chat are not filtered | no profanity filter exists anywhere in the client or server |
| Controlled substances | **No** content from the app. Users could mention or show them; the same user-generated-content answer covers it | nothing in the app depicts or promotes them |
| Gambling | **No** | coins buy features and gifts at fixed prices; the daily reward is a fixed claim, not a chance mechanic; there is no betting, no loot box and no random draw |
| User-generated content and user interaction | **Yes**, in full: private chat with text, images and voice notes; live streams with chat; one-to-one calls; gifts. Users can report a person, a message, a stream or a call, and block a person, from the app; moderators review reports and can remove content, end a stream or call, or suspend the account | see section 2 of the Data safety sheet; reporting and blocking paths in `docs/legal/evidence-notes.md` |
| Can users share their location? | **No** | no location permission and no location code |
| Digital purchases | **Yes**: coins, and a subscription when it is switched on | Play Billing |
| Ads | **No** | no advertising SDK |
| Does the app contain a web browser or unrestricted web access? | **No** | no WebView flow to open web content |

## 2.1 The gap this form has to be honest about

An image sent in private chat is not checked by anything. The only automated check in the app runs on live stream frames, every 45 seconds, and paid media is acted on only after somebody reports it. So a user can send an explicit image to another user and the app will not see it, and a seller can put an explicit paid image on sale and it stays up until a person reports it.

The answers above are written for an app that allows users to share images and video in private chat, and the store listing must not claim that chat images are screened, that the app reviews private messages, or that content is filtered before it is sent. Chat-image moderation is built and wired behind a switch that ships off (`CHAT_MEDIA_MODERATION_ENABLED`, default false at `backend/src/server.js:189`): with it off nothing scores a paid image, and turning it on is a provider decision the owner has not taken. The answer above stays **Yes** until that switch is on and enforced: only a check that is actually shipped and running changes the answer, and the answer is not softened in the meantime. What does exist is the reporting and blocking path in the UGC row, moderators who act on reports, and the automated check on streams.

Two things worth knowing before you answer:

- **The sexual content answer is Yes, and it will set the rating high.** It is Yes because the app does not prevent it, not because the product invites it. If you would rather answer No, the app needs a written content rule and an enforcement path for private chat images first; until that exists, Yes is the honest answer.
- **Moderation does not lower the answer.** Play asks what a user can reach, not what you intend.

## 3. Foreground service declarations

Two services declare `microphone|camera` in the manifest. Play asks for each type: a description of the functionality, what happens when the system defers or interrupts the task, a video, and a use case.

### 3.1 Calls (`CallForegroundService`)

**Description to enter in the console:**

> HUH keeps an active one-to-one voice or video call running when the user leaves the app, so the call does not drop when they check a message or lock the screen. The service starts only when the user is already in a call, and it shows a notification with the call state and an End call action. The microphone is used for the call audio; the camera is used only when the call is a video call.

**What happens if the task is deferred or interrupted:**

> If the system defers the start, the call screen stays in front and the service starts as soon as the app is allowed to. If the service is interrupted, the app reconnects the call and the notification shows the current state. Ending the call, or the End call action in the notification, stops the service.

**Use cases:** microphone: background audio access during a call. Camera: background camera streaming, for a video call that continues while the user is not in the app.

**The video must show:** the user starting a voice call and then a video call, leaving the app, and the notification with the End call action. Nothing else.

### 3.2 Live broadcast (`StreamForegroundService`)

**Description to enter in the console:**

> HUH keeps a user's live broadcast running when they leave the app, so the stream does not end when they switch away. The service starts only while the user is broadcasting, and it shows a notification, "You are live on HUH", with a Stop broadcast action that ends the stream the same way the stop button does. The microphone and camera are the ones already in use by the broadcast.

**What happens if the task is deferred or interrupted:**

> If the system defers the start, the broadcast keeps running in the app and the service starts when the app is allowed to; if the app is killed first, the broadcast ends. If the service is interrupted, the broadcast reconnects; if it cannot, the stream ends. The Stop broadcast action stops both the service and the stream.

**Use cases:** microphone: background audio access during the broadcast. Camera: background camera streaming.

**The video must show:** the user starting a broadcast, leaving the app, and the notification with Stop broadcast.

Note for the reviewer's benefit: this service is behind a server-side switch that ships off, so a build with the switch off never starts it. `[[OWNER: if the switch stays off for the build you upload, say so in the declaration rather than describing a service that never runs.]]`

### 3.3 Full-screen intent

Play asks for the core functionality that needs it.

> HUH is a calling app. `USE_FULL_SCREEN_INTENT` is used only for an incoming one-to-one call notification, so the call rings on a locked screen the way a phone call does. No other notification uses it.

Choose the "calling" core functionality option.

## 4. Other App content answers

| Field | Answer |
|---|---|
| Target audience | 18 and over. Not child-directed, no mixed audience |
| Ads | No ads |
| News app | No |
| COVID-19 contact tracing | No |
| Data safety | `data-safety-answer-sheet.md` |
| Privacy policy URL | `[[DOMAIN]]` once it exists |
| Account deletion URL | `[[DOMAIN]]` once it exists |
| App access (login required) | Provide a test account for review: `[[OWNER FACT: a Google account the reviewer can use, or a note that sign-in is with Google and a reviewer account will be supplied]]` |
| Government app | No |
| Financial features | In-app purchases only: coins, and a subscription when switched on. No loans, no crypto, no banking |
| Health | No |
| Advertising ID | Not used: the app does not include the advertising ID library |
