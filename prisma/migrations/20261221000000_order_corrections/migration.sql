-- Preserve original evidence; corrections append stock movements and one-way metadata.
ALTER TABLE orders ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidReason" TEXT, ADD COLUMN "voidedByUserId" TEXT,
 ADD COLUMN "reinstatedRefundAmount" DECIMAL(20,2) NOT NULL DEFAULT 0;
ALTER TABLE orders DROP CONSTRAINT order_status_valid;
ALTER TABLE orders ADD CONSTRAINT order_status_valid CHECK ("orderStatus" IN ('Active','Cancelled','Voided')),
 ADD CONSTRAINT order_void_valid CHECK (("orderStatus"='Voided')=("voidedAt" IS NOT NULL) AND ("voidedAt" IS NULL OR length(trim("voidReason"))>0) AND "reinstatedRefundAmount">=0);
ALTER TABLE order_returns ADD COLUMN "reversedAt" TIMESTAMP(3), ADD COLUMN "reversalReason" TEXT, ADD COLUMN "reversedByUserId" TEXT;
ALTER TABLE order_adjustments ADD COLUMN "reversedAt" TIMESTAMP(3);
ALTER TABLE order_return_receipts ADD COLUMN "reversedAt" TIMESTAMP(3);
ALTER TABLE order_returns ADD CONSTRAINT return_reversal_reason CHECK ("reversedAt" IS NULL OR length(trim("reversalReason"))>0);

-- The original financial/quantity evidence remains immutable. Only a one-way
-- reversal marker is permitted; a reversal cannot itself be erased or edited.
CREATE FUNCTION commerce_reversal_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD."reversedAt" IS NULL AND NEW."reversedAt" IS NOT NULL
 AND (to_jsonb(NEW)-'reversedAt')=(to_jsonb(OLD)-'reversedAt') THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Ledger evidence is immutable; only a one-way reversal marker is allowed';
END $$;
DROP TRIGGER order_adjustments_immutable ON order_adjustments;
CREATE TRIGGER order_adjustments_immutable BEFORE UPDATE OR DELETE ON order_adjustments FOR EACH ROW EXECUTE FUNCTION commerce_reversal_marker();
DROP TRIGGER order_return_receipts_immutable ON order_return_receipts;
CREATE TRIGGER order_return_receipts_immutable BEFORE UPDATE OR DELETE ON order_return_receipts FOR EACH ROW EXECUTE FUNCTION commerce_reversal_marker();
CREATE OR REPLACE FUNCTION commerce_final_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD."reversedAt" IS NULL AND NEW."reversedAt" IS NOT NULL AND length(trim(NEW."reversalReason"))>0
 AND (to_jsonb(NEW)-ARRAY['reversedAt','reversalReason','reversedByUserId','updatedAt'])=(to_jsonb(OLD)-ARRAY['reversedAt','reversalReason','reversedByUserId','updatedAt']) THEN RETURN NEW; END IF;
 IF TG_OP='DELETE' OR OLD."reversedAt" IS NOT NULL OR (to_jsonb(NEW)-'refundState'-'updatedAt') IS DISTINCT FROM (to_jsonb(OLD)-'refundState'-'updatedAt') THEN
 RAISE EXCEPTION 'Saved returns are immutable; record a correcting event'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION commerce_void_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD."orderStatus"='Voided' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Voided orders cannot be edited'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER commerce_void_final BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION commerce_void_final();

CREATE OR REPLACE FUNCTION commerce_analytics_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_order text; fulfilled integer; prior bigint; legacy bigint; linked integer;
BEGIN
 IF TG_TABLE_NAME='order_return_receipt_items' THEN
  SELECT "orderId" INTO parent_order FROM order_return_receipts WHERE id=NEW."receiptId" AND "ownerId"=NEW."ownerId";
  PERFORM id FROM orders WHERE id=parent_order FOR UPDATE;
  SELECT "shippedQuantity" INTO fulfilled FROM order_items WHERE id=NEW."orderItemId" AND "orderId"=parent_order AND "ownerId"=NEW."ownerId";
  IF fulfilled IS NULL THEN RAISE EXCEPTION 'Return receipt line belongs to another order'; END IF;
  SELECT COALESCE(SUM(i."receivedQuantity"),0) INTO prior FROM order_return_receipt_items i JOIN order_return_receipts r ON r.id=i."receiptId" WHERE i."orderItemId"=NEW."orderItemId" AND r."reversedAt" IS NULL;
  SELECT COALESCE(SUM(i."returnQuantity"),0) INTO legacy FROM order_return_items i JOIN order_returns r ON r.id=i."orderReturnId" WHERE r."reversedAt" IS NULL AND i."orderItemId"=NEW."orderItemId" AND i.disposition='Returned' AND NOT EXISTS(SELECT 1 FROM order_return_receipts p WHERE p."orderReturnId"=r.id);
  IF prior+legacy+NEW."receivedQuantity">fulfilled THEN RAISE EXCEPTION 'Physical returns exceed fulfilled units'; END IF;
  IF NEW."restockedQuantity">0 AND NOT EXISTS(SELECT 1 FROM inventory_stock_movements WHERE id=NEW."stockMovementId" AND "ownerId"=NEW."ownerId" AND "inventoryItemId"=NEW."inventoryItemId" AND "orderItemId"=NEW."orderItemId" AND "quantityChange"=NEW."restockedQuantity" AND reason='Return') THEN RAISE EXCEPTION 'Restock receipt does not match stock movement'; END IF;
 ELSIF TG_TABLE_NAME='order_adjustment_items' THEN
  SELECT "orderId" INTO parent_order FROM order_adjustments WHERE id=NEW."adjustmentId" AND "ownerId"=NEW."ownerId";
  PERFORM id FROM orders WHERE id=parent_order FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM order_items WHERE id=NEW."orderItemId" AND "orderId"=parent_order AND "ownerId"=NEW."ownerId") THEN RAISE EXCEPTION 'Adjustment line belongs to another order'; END IF;
  IF (SELECT kind FROM order_adjustments WHERE id=NEW."adjustmentId")='Cancellation' THEN
   SELECT COALESCE(SUM(i.quantity),0) INTO prior FROM order_adjustment_items i JOIN order_adjustments a ON a.id=i."adjustmentId" WHERE i."orderItemId"=NEW."orderItemId" AND a.kind='Cancellation' AND a."reversedAt" IS NULL;
   SELECT COALESCE(SUM(i."returnQuantity"),0) INTO legacy FROM order_return_items i JOIN order_returns r ON r.id=i."orderReturnId" WHERE i."orderItemId"=NEW."orderItemId" AND r."reversedAt" IS NULL;
   SELECT "shippedQuantity" INTO fulfilled FROM order_items WHERE id=NEW."orderItemId";
   IF prior+NEW.quantity>(SELECT quantity-GREATEST(fulfilled,legacy) FROM order_items WHERE id=NEW."orderItemId") THEN RAISE EXCEPTION 'Cancellation exceeds unresolved units'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='order_return_items' THEN
  SELECT "orderId" INTO parent_order FROM order_returns WHERE id=NEW."orderReturnId" AND "ownerId"=NEW."ownerId";
  PERFORM id FROM orders WHERE id=parent_order FOR UPDATE;
  SELECT "shippedQuantity" INTO fulfilled FROM order_items WHERE id=NEW."orderItemId" AND "orderId"=parent_order AND "ownerId"=NEW."ownerId";
  IF fulfilled IS NULL THEN RAISE EXCEPTION 'Return line belongs to another order'; END IF;
  SELECT COALESCE(SUM(i."returnQuantity"),0) INTO prior FROM order_return_items i JOIN order_returns r ON r.id=i."orderReturnId" WHERE i."orderItemId"=NEW."orderItemId" AND r."reversedAt" IS NULL;
  IF prior+NEW."returnQuantity">fulfilled THEN RAISE EXCEPTION 'Return exceeds fulfilled units'; END IF;
 ELSIF TG_TABLE_NAME='order_return_receipts' THEN
  IF NEW."orderReturnId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM order_returns WHERE id=NEW."orderReturnId" AND "orderId"=NEW."orderId" AND "ownerId"=NEW."ownerId") THEN RAISE EXCEPTION 'Return receipt belongs to another order'; END IF;
 END IF;
 RETURN NEW;
END $$;
