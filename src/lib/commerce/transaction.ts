import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import { averageInventoryCost } from "./inventory-cost";

export class CommerceError extends Error {}

export async function commerceTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      });
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (["P2034", "P2002"].includes(error.code) ||
          (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))));
      if (!retryable || attempt >= 3) throw error;
      // Retry the entire transaction so availability and idempotency are read again.
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}

export async function lockOrder(tx: Prisma.TransactionClient, ownerId: string, orderId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM orders WHERE "orderStatus" <> 'Voided' AND id = ${orderId} AND "ownerId" = ${ownerId} FOR UPDATE
  `;
  if (!rows.length) throw new CommerceError("Order was not found.");
}

export async function adjustStock(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    inventoryItemId: string;
    quantityChange: number;
    reason: string;
    actorUserId?: string;
    orderId?: string;
    orderItemId?: string;
    notes?: string;
    idempotencyKey?: string;
    incomingUnitCost?: Prisma.Decimal.Value;
    outgoingUnitCost?: Prisma.Decimal.Value;
  },
) {
  if (!input.quantityChange) return;
  const result = await tx.inventoryItem.updateMany({
    where: {
      id: input.inventoryItemId,
      ownerId: input.ownerId,
      ...(input.quantityChange < 0 ? { stock: { gte: -input.quantityChange } } : {}),
    },
    data: { stock: { increment: input.quantityChange } },
  });
  if (result.count !== 1)
    throw new CommerceError("Insufficient stock or inventory item unavailable. Refresh and try again.");
  const item = await tx.inventoryItem.findUniqueOrThrow({
    where: { id: input.inventoryItemId },
    select: { stock: true, cost: true },
  });
  const { incomingUnitCost, outgoingUnitCost, ...movement } = input;
  const unitCost = new Prisma.Decimal(
    input.quantityChange > 0 ? (incomingUnitCost ?? item.cost) : (outgoingUnitCost ?? item.cost),
  );
  if (input.quantityChange > 0 && incomingUnitCost !== undefined) {
    const cost = averageInventoryCost(item.stock - input.quantityChange, item.cost, input.quantityChange, unitCost);
    await tx.inventoryItem.update({ where: { id: input.inventoryItemId }, data: { cost } });
  }
  if (input.quantityChange < 0 && outgoingUnitCost !== undefined) {
    const value = new Prisma.Decimal(item.cost)
      .times(item.stock - input.quantityChange)
      .plus(unitCost.times(input.quantityChange));
    if (!value.isFinite() || value.isNegative())
      throw new CommerceError(
        "Inventory costs changed; review the acquisition costs before undoing this stock receipt.",
      );
    if (item.stock > 0)
      await tx.inventoryItem.update({
        where: { id: input.inventoryItemId },
        data: { cost: value.div(item.stock).toDecimalPlaces(10) },
      });
  }
  await tx.inventoryStockMovement.create({ data: { ...movement, unitCost, balanceAfter: item.stock } });
}
