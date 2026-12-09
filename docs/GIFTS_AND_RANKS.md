# Paid gifts and account ranks

Two things live here: the paid gift catalog an admin prices and the app plays, and the rank
every account carries. Both are server data with server rules; the client only renders what
it is given.

## Gift catalog

`gift_catalog` (migration `008`) is the source of truth for what a gift is called, what it
costs, whether it is on sale, and which animation and sound slot it uses.

| Field | Meaning |
| --- | --- |
| `gift_id` | stable id the app and the ledger use (`gift_rose`, ...) |
| `name_ar` / `name_en` | display names |
| `emoji` | fallback when no animation asset is installed |
| `coins_cost` | the price the ledger charges; a client price is only compared against it |
| `tier` | `STANDARD`, `PREMIUM`, `LEGENDARY` - presentation only, never a price rule |
| `animation_key` / `sound_key` | the asset slot the app resolves (`gift_<key>`), empty = silent/static |
| `sort_order`, `is_active` | ordering and availability |

The seed rows match the prices that were previously hard-coded, so shipping this does not
change what any gift costs.

### API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/gifts` | public | active catalog, with `animationKey`/`soundKey` |
| `GET /api/wallet/gifts` | public | same list, kept for older builds |
| `GET /api/gifts/feed?limit=20` | public | recent public gift events (sender, recipient, gift, coins) |
| `GET /api/users/<uid>/public` | public | display name, rank, gifts received, recent gifts |
| `GET /api/ranks/me` | signed in | own rank + the tier table |
| `GET /api/admin/gifts` | `ECONOMY_CONFIG_READ` | full catalog including inactive gifts |
| `PUT /api/admin/gifts` | `ECONOMY_CONFIG_WRITE` | replace the catalog (audited) |
| `GET /api/admin/ranks/tiers` | `BADGES_READ` | tier table |
| `PUT /api/admin/ranks/tiers` | `BADGES_WRITE` | replace the tier table (audited) |

Sending a gift still goes through `POST /api/wallet/gift`. The price now comes from
`gift_catalog`, so repricing in the admin panel takes effect on the next request, and an
inactive gift answers `400 GIFT_UNAVAILABLE`.

## Gift events

Every sent gift writes a row to `gift_events` with the sender and recipient names copied in,
so the public feed and a profile's gift history never depend on a later rename or a deleted
account. The feed is what makes a gift public: the receiver's profile shows their recent
gifts, and the feed shows the newest across the platform.

`stream_id` on a gift event is the live room the server resolved the gift into, never a value
the client chose: `POST /api/wallet/gift` refuses a `streamId` that is not a live stream with
`409 STREAM_NOT_LIVE` before charging anything, and files the gift against that room's own id.
A gift the client addresses to someone other than the room's host is still filed against the
room, but it does not credit the host's diamond counter, because those coins never reached the
host. Anything that reads a per-stream gift total reads this column, so the room it names is
the room the gift was actually sent in.

## Ranks

A rank is computed on the server from counters the server already owns, never from anything
the client sends:

```
score = purchasedCoins * 1 + spentCoins * 2 + giftsSent * 5 + giftsReceived * 3 + callsCompleted * 4
```

- `purchasedCoins` is the wallet's lifetime credited total (Google Play purchases and rewards).
- `spentCoins` is the wallet's lifetime spend.
- `giftsSent` / `giftsReceived` / `callsCompleted` come from `daily_activity_counters`, which
  the server writes when a gift is sent, a match completes, or a stream is watched.

Tiers are a table (`rank_tiers`), editable by an admin, defaulting to Bronze 0, Silver 500,
Gold 2,000, Platinum 6,000, Diamond 15,000, Legend 40,000. Weights live in
`backend/src/ranks.js` (`DEFAULT_RANK_WEIGHTS`) and are pure arithmetic, so the tiers can be
retuned without touching the scoring code.

## Gift assets

Shipped under `app/src/main/res/raw/`, one pair per catalog slot. Sources, authors and licences are in
`docs/GIFT_ASSET_LICENCES.md`; the CC BY credit shows in the app under Profile, "Licences & credits".

- Animation: `gift_anim_<key>.json` (a Lottie, played once in the gift card). It is not `gift_<key>.json`
  because the sound `gift_<key>.ogg` would then share one resource name and break the build.
- Sound: `gift_<key>.ogg`.
- A catalog slot with no file falls back to the emoji and silence, never an error.
- A new gift added in the admin tab needs the same two files in a new app build, or it plays nothing.
