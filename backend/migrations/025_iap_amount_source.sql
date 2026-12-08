-- amount_micros was filled from the server catalog's USD price, but the column reads as the amount
-- Google charged. Google's ProductPurchase resource (androidpublisher v3, purchases.products.get)
-- reports no price at all, so a row now records where its amount came from instead of implying a
-- charge that was never observed. 'catalog_usd' means the number is our price list; 'google_play'
-- means the receipt itself reported it.
--
-- amount_micros is NOT revenue when amount_source is 'catalog_usd': it is our own USD price
-- list, not what Google charged. Anything that sums this column must filter on amount_source.
ALTER TABLE iap_transactions ADD COLUMN IF NOT EXISTS amount_source TEXT NOT NULL DEFAULT 'catalog_usd';

-- The safe figure is the one that is easy to sum: revenue_micros is the amount only when the receipt
-- reported it, and 0 when the row carries our catalog price. A report that sums this column cannot
-- count a price list as revenue by accident.
ALTER TABLE iap_transactions
  ADD COLUMN IF NOT EXISTS revenue_micros BIGINT
  GENERATED ALWAYS AS (CASE WHEN amount_source = 'google_play' THEN amount_micros ELSE 0 END) STORED;
