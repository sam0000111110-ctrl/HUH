# What only the owner can supply

Everything in this list is a business or legal fact. The code cannot produce it, so each one is left as a marked placeholder in the drafts. Fill them and the drafts become publishable; until then, the privacy policy and the deletion page cannot go to Play, because Play requires a working privacy policy URL and a working deletion URL.

`[[...]]` is the exact marker in the files, so a search for `[[` finds every gap.

## Must exist before Play submission

| Marker | What it is | Where it appears | Why it blocks |
|---|---|---|---|
| `[[DOMAIN]]` | The domain the pages are hosted on | privacy policy, deletion page, `PLAY_CONSOLE_FACTS.md` | Play has two required URLs and neither can be filled without it |
| `[[PRIVACY EMAIL]]` | A real, monitored inbox for privacy and deletion requests | privacy policy, deletion page | the policy names it as the contact and the deletion page offers it as the no-app path |
| `[[LEGAL ENTITY NAME]]` | The name to print as the operator: your own name, "individual", or a company if you form one | all three public pages, and it must match the developer name on the listing | the deletion page and the listing have to name the same developer |
| `[[REGISTERED ADDRESS]]` | A postal address for the operator | privacy policy, terms | most privacy laws require a contact address |
| `[[SUPPORT EMAIL]]` | Where users ask for a review of a moderation decision and where Play sends the moderation contact | terms, `content-rating-and-declarations.md` | Play asks for a moderation contact for an app with user content |
| `[[DATE]]` | The date the policy and terms take effect | privacy policy, terms | a policy with no date is not a policy |
| `[[JURISDICTION]]`, `[[COURTS / ARBITRATION]]` | Governing law and where disputes are heard | terms | a lawyer in that jurisdiction has to write it, not a template |
| `[[PRIVACY POLICY URL]]` | The address the policy is published at, linked from the deletion page and entered in the console | deletion page, `PLAY_CONSOLE_FACTS.md` | Play requires it as a working URL |
| `[[OWNER FACT: the page URL...]]` | The address of the deletion page, entered in the console as the Delete account URL | deletion page | Play requires it as a working URL, and it is the one field in the console that stays empty today |
| `[[OWNER FACT: the number of days you commit to...]]` | How fast the email route answers a deletion request | deletion page | the page promises an answer, so it needs a number |
| `[[OWNER FACT: a Google account the reviewer can use...]]` | How a Play reviewer signs in, since there is no email sign-up | `content-rating-and-declarations.md` | review stops without it |

## Decisions the code does not make

| Marker | The question | What the code does today |
|---|---|---|
| `[[OWNER: confirm the retention job is switched on in production...]]` | Turn the retention purge on, or publish the pages saying the periods are not enforced yet | ships off (`enabled: false`, `dryRun: true`); nothing is deleted on a schedule until it is on |
| `[[OWNER DECISION: what happens to the coin balance of a banned account]]` | Kept for appeal, refunded, or lost | spending is blocked; the balance is not touched |
| `[[OWNER DECISION: confirm you want this stated]]` (coins lost on deletion) | Say it plainly, or pay balances out (which needs the withdrawal work) | the account is closed and the balance is not paid out |
| `[[OWNER DECISION: no period is set for the under-18 device record]]` | Pick a retention period for the device lock | the row has no expiry |
| `[[OWNER: have your lawyer set the exact content rules...]]` | The adult-content line | nothing prevents adult content in private chat; stream frames are checked, chat images are not |
| `[[OWNER DECISION]]` in the content rating, sexual content row | Whether the app allows sexual content | same as above, and this answer decides the rating |
| `[[OWNER: keep the subscription sentence only once the subscription exists]]` | Keep or drop the VIP paragraph | subscription ships off and has no Play product yet |
| `[[OWNER: decide whether the Firebase sign-in record should also be erased]]` | **Decided 8 Dec 2026: erase it**, and the route does it now (`backend/src/accountAuthDeletion.js:33`); publication is still the owner's call | the Auth record is deleted on deletion, with a disable-and-revoke fallback if the delete itself fails |
| Not a `[[ ]]` marker: the words **No fixed period** in the kept tables | **Decided 8 Dec 2026: keep it as written.** No purge period is added to the code or to the page | the record stays as the thing reports, moderation records and payout rows point at, holding the account's status, its role and the decisions taken about it, and nothing that names a person |
| `[[OWNER DECISION: whether an invitation to someone who is not a user must reach them]]` | Tell a person who is not a user that their phone number or email address was stored for an invitation - an SMS or an email, which this backend does not send at all - or accept that the first they hear of it is when they open the app and find it | nothing is sent to a contact that matches no verified account: `deliverAgencyInvite` answers with no notification. The app no longer says the invite went to that person: it says the invite was saved and will be there when they join (`vm_subagent_invite_saved`), and the sentence that it went to them is shown only when a push actually reached a device. The contact is erased 30 days after the invitation is decided, and the hash of it that stays is deleted 5 years after the contact was |
| `[[OWNER: if the switch stays off for the build you upload...]]` | Declare the stream foreground service even though it never starts | the service starts only when the server switch is on |
| `[[OWNER: add the transfer wording / the specific rights]]` | International transfers, and the rights your law gives people | the policy describes what the app does and leaves the legal wording open |

## Third-party facts to read off the providers' own pages

| Marker | What to find out | Why it changes an answer |
|---|---|---|
| ~~Which Gemini provider the Firebase project uses~~ | Settled by the code: `AiTranslationService.kt:79` selects the Gemini Developer API backend, so Google's 55-day abuse-monitoring retention applies and the privacy policy now says so | nothing left to supply |
| `[[HOSTING PROVIDER AND REGION]]` | Where the database runs | the policy must name it, and the transfer wording depends on the region |
| Firebase AI Logic retention | Whether Google keeps the text sent for translation | decides whether translated text is Ephemeral |
| Firestore and Storage backup retention | The project's backup and point-in-time-recovery setting | the 14-day figure covers the database dump only |

## Three operational gates

1. **An off-box copy of the database dump.** The 14-day backup claim is only true if `deploy/backup.sh` runs and its dump is copied off the host (`HUH_BACKUP_OFFBOX_CMD`). Without the off-box copy the claim in the policy is wrong for the case that matters.
2. **A person who answers `[[PRIVACY EMAIL]]`.** The deletion page promises an answer. Nobody answers it today.
3. **A moderation provider key in production, and the vendor name in the policy.** The policy leaves the vendor as `[[MODERATION PROVIDER NAME]]` because which one runs is a deployment fact: the server picks Google Cloud Vision SafeSearch, Sightengine or OpenAI from `MODERATION_PROVIDER`, or from whichever key is set, and with none set it falls back to a keyword-only check that reads no image and sends nothing off our server (`backend/src/moderationService.js:339` (`MODERATION_PROVIDER`), the startup warning at `backend/src/hardening.js:150`). Fill that name in the policy and in the Data safety sheet together, and fill it before the form is submitted: if production ends up with no key, the fallback runs, no frame leaves our server, and the Videos row's **Collected** answer is wrong as well as its Shared cell.
