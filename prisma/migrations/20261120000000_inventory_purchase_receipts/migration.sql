-- Existing inventory costs remain the starting valuation. Do not invent historical receipts.
ALTER TABLE inventory_investment_entries
  ADD COLUMN "supplierName" TEXT,
  ADD COLUMN "purchasedOn" DATE;
ALTER TABLE inventory_stock_movements
  ADD COLUMN "unitCost" DECIMAL(30,10),
  ADD CONSTRAINT inventory_movement_cost_nonnegative CHECK ("unitCost" IS NULL OR "unitCost" >= 0);
