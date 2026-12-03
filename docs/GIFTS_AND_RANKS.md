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

## Assets the app needs from you

The catalog already names a slot per gift (`gift_rose`, `gift_heart`, `gift_crown`,
`gift_diamond`, `gift_car`, `gift_rocket`). Drop these files in and the app plays them with
no code change; until then it shows the emoji and stays silent.

1. **Animation per gift**: one Lottie JSON, transparent background, 1080x1920 safe area,
   1-3 seconds, played once over the screen.
   `app/src/main/res/raw/gift_rose.json`, `gift_heart.json`, `gift_crown.json`,
   `gift_diamond.json`, `gift_car.json`, `gift_rocket.json`.
2. **Sound per gift**: one short clip, OGG or MP3, under 200 KB, 1-2 seconds, peak-normalised.
   `app/src/main/res/raw/gift_rose.ogg` and the same name for the other five.
3. **Optional**: one ambience clip for the LEGENDARY tier (`gift_legendary_ambience.ogg`) if
   you want the two big gifts to feel different from the rest.

Any new gift you add in the admin panel needs the same two files, or it simply plays nothing.
