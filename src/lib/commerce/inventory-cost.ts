import { Prisma } from "@prisma/client";

/** Moving average of available units. Reserved units keep their order-line cost. */
export function averageInventoryCost(
  available: number,
  currentCost: Prisma.Decimal.Value,
  received: number,
  receiptCost: Prisma.Decimal.Value,
) {
  if (available < 0 || received <= 0 || !Number.isSafeInteger(available) || !Number.isSafeInteger(received))
    throw new Error("Invalid inventory quantities.");
  const current = new Prisma.Decimal(currentCost);
  const incoming = new Prisma.Decimal(receiptCost);
  if (!current.isFinite() || !incoming.isFinite() || current.isNegative() || incoming.isNegative())
    throw new Error("Invalid inventory cost.");
  return current
    .times(available)
    .plus(incoming.times(received))
    .div(available + received)
    .toDecimalPlaces(10);
}
