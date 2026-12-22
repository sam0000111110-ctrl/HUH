# Server-side image derivatives

What this is: after a chat image is uploaded, the backend decodes it once, writes a small WebP
thumbnail and a re-encoded full copy beside the original, and records both paths on the message
document so a client can ask for the small one in a bubble and the big one when it needs it.

It answers item 3 of `docs/VETERAN_PRACTICES_AUDIT.md` (media pipeline) and nothing else in it. That
audit's finding stands: at 1,000 users the storage is about USD 0.65 a month, so this is not a
storage-cost change. It is a bytes-to-the-phone change, which is what a user on a slow connection
feels, and the audit's own recommendation was the 128 px avatar variant for exactly that reason.

On by default since 2026-12-22 (`IMAGE_PIPELINE_ENABLED=true`), decided under the owner's standing
delegation to take product decisions and reversible with one word from him; set it to `false` to
restore the old behaviour exactly. Off, nothing in this document happens: no
object is read, nothing is written, and `POST /api/chat/media-url` answers with the original object
whatever the body names. `backend/test/chatMediaFinalizeRoute.test.js` proves that off-state at the
route, including that the storage layer is never called.

## The sizes, and why those numbers

| Variant | Longest edge | Quality | Serves |
|---|---|---|---|
| `thumb` | 512 px | WebP 72 | a chat bubble (about 220 dp, so 512 px at 2.3x) and a 128 dp avatar slot (512 px is 4x) |
| `full` | 1600 px | WebP 80 | the picture itself, at no worse than the quality the client uploaded |

| Constant | Where | Value |
|---|---|---|
| `THUMB_MAX_EDGE` | `backend/src/imagePipeline.js:40` | 512 |
| `THUMB_QUALITY` | `backend/src/imagePipeline.js:42` | 72 |
| `FULL_MAX_EDGE` | `backend/src/imagePipeline.js:48` | 1600 |

A test pins these numbers, so an edit to one of them is a failing test rather than a quiet change to
what every phone downloads.

Neither variant is ever enlarged. The client already downscales every picked image to 720 px before
uploading (`app/src/main/java/com/example/util/MediaImageHelper.kt`), so in practice the full copy
is the same 720 px frame in a cheaper encoding, and a future larger upload is what the 1600 px
ceiling is for.

Measured on two fixtures, in `backend/test/imagePipeline.test.js`, on a laptop:

| Fixture | Source | `thumb` | `full` | What happened |
|---|---|---|---|---|
| 900x675 heavy fine noise | 145,496 B | 15,318 B (-89%) | 147,468 B (+1%) | the full copy was **dropped**: it is not smaller than the original |
| 900x675 smooth gradients | 10,860 B | 1,514 B (-86%) | 4,808 B (-56%) | both written |

The second row is the ordinary case and the first is the worst one. The rule that follows from it:
**the full copy is only stored when re-encoding actually made it smaller.** A picture this pipeline
cannot help keeps its original and loses nothing. No real photograph has been measured; both
fixtures are synthetic, which is the main limit on these numbers.

## Where the objects live

```
private_chats/{chatId}/{uid}/{messageId}.jpg          the original, uploaded by the client
private_chats/{chatId}/{uid}/{messageId}.thumb.webp   thumbnail, same folder
private_chats/{chatId}/{uid}/{messageId}.full.webp    re-encoded full copy, same folder

paid_media/{chatId}/{uid}/{messageId}.jpg             a priced image, no client may read it
paid_thumbs/{chatId}/{messageId}.webp                 its thumbnail, readable by the two participants
```

`derivativeObjectPath` (`backend/src/mediaDerivatives.js:64`) builds every path from the chat, the
message id and the original's own folder. Nothing in a request names a path, so a caller cannot ask
for one outside the folder the original sits in, and a path that means to leave its folder is
refused on sight.

**Free chat media keeps the existing rules untouched.** The derivatives sit under the same
`private_chats/{chatId}/{uid}/` folder, `storage.rules` is not edited by this change, and
`chatScopedMediaPath` in `backend/src/signedMediaUrl.js` already accepts a file that starts with the
message id.

**Paid media is the one new prefix, and it is the one deliberate widening.** A buyer has to see
something before paying, and today they see a placeholder with a price because the object is
unreadable by design. `paid_thumbs/` is readable by no client either - no rule grants it - and it is
signed only by the backend, only for the two participants of the chat, only for the thumbnail, and
only when the object exists (`backend/src/chatMediaAccess.js:161`). The full image is never on that
prefix and never signed before a charge: a request for `variant: "full"` on a paid image falls
through to the same refusal it gets today. `backend/test/chatMediaVariants.test.js` pins both
halves: the thumbnail is signed before payment, the image is not.

The paid original is never re-encoded, replaced or moved. The delivery path hands the buyer the bytes
the seller uploaded, a moderation score was taken on those bytes, and a clearance is bound to that
object's generation - so a paid image gets a thumbnail and keeps its original.

## The flow

1. The client uploads to Storage as it does today, then calls `POST /api/chat/media-finalize` with
   `{chatId, messageId, kind}` (`backend/src/routes/calls.js:298`). `kind` is `chat` for free media
   and `paid` for a priced upload.
2. The route decides who may ask - a participant of the chat for free media, the seller for a priced
   upload - and which object the message owns, from the document, never from the body.
3. `deriveImageDerivatives` (`backend/src/mediaDerivatives.js:291`) reads the object, sniffs the type
   from the bytes, plans the boxes, encodes, and writes the derivatives.
4. The paths, sizes and content type are merged onto the message document as `mediaVariants`
   (`backend/src/mediaDerivatives.js:260`). A path, not a URL: a signed URL is a ten-minute
   credential and a document outlives it by years.
5. To render, the client calls `POST /api/chat/media-url` with `variant: "thumb"` or `"full"`. The
   answer carries `variant` only when that derivative is the object being signed, so a client that
   gets no `variant` back falls back to the original without reading a status code.
6. A derivative object is written with `Cache-Control: private, max-age=31536000, immutable`. Without
   it every re-signed URL would be a new download, which is the bandwidth this change exists to
   remove.

## When it fails

The original is never touched, and every failure is a code, a log line and a counter - never a lost
image and never an exception out of the route:

| What happened | Route answer | Counter `media_derivatives_total{outcome}` |
|---|---|---|
| this build has no decoder (`sharp` is optional) | `503 IMAGE_PIPELINE_UNAVAILABLE` | `encoder_unavailable` |
| the object is not there | `200 {derived:false, code:'SOURCE_MISSING'}` | `source_missing` |
| the bytes are not a decodable image | `200 {derived:false, code:'UNDECODABLE'}` | `not_decodable` |
| a derivative would not store | `200 {derived:false, code:'STORAGE_WRITE_FAILED'}` | `write_failed` |
| stored, full copy dropped as not smaller | `200 {derived:true}` | `derived_thumb_only` |
| stored | `200 {derived:true}` | `derived` |

A failed finalize leaves the client with exactly what it had: the image it uploaded, at the original
URL. That is the case `backend/test/mediaDerivatives.test.js` and
`backend/test/chatMediaFinalizeRoute.test.js` check by asserting the original object is never the
target of a write or a delete.

## Takedown

A takedown removes every object the image exists as: the image itself, the delivered copies, the
staged tiers, and the derivatives the pipeline wrote. The derivatives are named by no document - they
are derived from the original's folder and the message id - so the takedown computes the paths the
pipeline wrote (`derivativePathsForMessage`, `backend/src/mediaDerivatives.js:110`) and deletes them
in the same call (`backend/src/paidMediaTakedown.js:112`). A delete that fails fails the takedown with
`MEDIA_TAKEDOWN_FAILED` instead of being reported as gone, and the audit row carries both lists:
`removedObjects` for the image and its copies, `removedDerivatives` for the thumbnail and the full
copy.

The image itself has to go, not only the derivatives: `storage.rules` lets a participant read their
own `private_chats/` folder, so an original left behind is bytes a participant can still open, which
is the opposite of what an admin asks for. The path is taken from the message document, never from a
request, and held to the shape of this chat and this message.

The signing route refuses anything for a taken-down message before it looks for an object
(`backend/src/chatMediaAccess.js:144`), so a client that kept a URL gets `410 CHAT_MEDIA_REMOVED` and
storage is never probed. The refund does not depend on the object: it reads the purchase rows, so
buyers are paid after the bytes are gone. `backend/test/mediaDerivativeTakedown.test.js` pins the free
and the paid case, and `backend/test/chatMediaViolationCascade.test.js` pins that the sweep still runs
once, after the image has been deleted.

## The dependency

The decoder is `sharp` (libvips), declared as an **optional** dependency in
`backend/package.json` and imported lazily by `loadImageEncoder` at `backend/src/imagePipeline.js:154`. Optional on
purpose: a native module that builds on a laptop and fails in the container is worse than no feature,
so a platform with no prebuilt binary installs nothing, `loadImageEncoder()` answers null, and the
feature reports itself unavailable instead of failing the process or the image build.

`sharp` publishes prebuilt binaries for `linuxmusl-x64`, which is the `node:22-alpine` base of
`backend/Dockerfile`, and the CI backend job builds that image and starts it. **The container build
has not been run from this environment** (no Docker here): the install is proven on a glibc host,
and the container proof is the PR's `backend` job, which now asks the built image for the encoder
before it starts the server.

## What the client does with it

- The chat bubble asks for `thumb` and renders it; the full copy is there for a screen that needs
  it. A missing derivative is not an error in the app - the request comes back as the original.
- The friend list shows a text preview per conversation today, and profile avatars come from
  `photoUrl` (an external photo, not an object this pipeline sees), so there is no list of images to
  switch to thumbnails yet. The 512 px file is the one a 128 dp avatar slot would use when it does.
- Paid media: the thumbnail is served before a charge, but the app still shows a placeholder until
  someone decides what a pre-purchase preview looks like. Serving it is this change; showing it is a
  product decision, and it is not made here.

## What is not verified

- **The Docker build with the new dependency.** No Docker in the environment this was written in;
  see above for what stands in for it.
- **A real photo, a real device, a real bucket.** Every number in this document comes from fixtures
  on a laptop, and every storage call in the tests is a fake that answers the same shapes as the GCS
  JSON API. No object has been written to a real Firebase Storage bucket by this code.
- **The Android side.** The app is not changed by this PR; it keeps using the original URL. Wiring
  the bubble to the thumbnail is the next change, and it is the one that makes the saving visible to
  a user.
- **Cost at scale.** The audit's arithmetic (about $1 a month of media at 1,000 concurrent users)
  stands; this change adds up to two small objects per image, and no invoice has been read.
