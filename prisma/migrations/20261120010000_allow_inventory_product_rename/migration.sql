-- Names are editable labels. Preserve workspace, product ID, SKU, unit, barcode, and location guards.
CREATE OR REPLACE FUNCTION commerce_inventory_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked BOOLEAN;
BEGIN
  IF NEW."productId" IS DISTINCT FROM OLD."productId" OR NEW."ownerId" IS DISTINCT FROM OLD."ownerId" THEN
    RAISE EXCEPTION 'Inventory product identity and workspace cannot be changed';
  END IF;
  linked := OLD.stock <> 0
    OR EXISTS (SELECT 1 FROM order_items WHERE "inventoryItemId" = OLD.id)
    OR EXISTS (SELECT 1 FROM order_return_items WHERE "inventoryItemId" = OLD.id)
    OR EXISTS (SELECT 1 FROM inventory_stock_movements WHERE "inventoryItemId" = OLD.id);
  IF linked AND NEW."locationId" IS DISTINCT FROM OLD."locationId" AND NOT EXISTS (
    SELECT 1 FROM inventory_location_merges m
    WHERE m."ownerId" = OLD."ownerId"
      AND m."sourceLocationId" = OLD."locationId"
      AND m."targetLocationId" = NEW."locationId"
      AND m."transactionId" = txid_current()
      AND OLD.id = ANY(m."itemIds")
  ) THEN
    RAISE EXCEPTION 'Inventory location is locked; use a stock transfer';
  END IF;
  IF (linked OR EXISTS (SELECT 1 FROM inventory_items WHERE "productId" = OLD."productId" AND id <> OLD.id))
    AND (NEW.sku IS DISTINCT FROM OLD.sku
      OR NEW.unit IS DISTINCT FROM OLD.unit OR NEW.barcode IS DISTINCT FROM OLD.barcode) THEN
    RAISE EXCEPTION 'Recorded inventory identity is locked; create a new product instead';
  END IF;
  RETURN NEW;
END $$;
