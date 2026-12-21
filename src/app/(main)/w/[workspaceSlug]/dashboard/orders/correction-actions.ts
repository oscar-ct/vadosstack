"use server";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import { can, getPermittedDashboardAuthorization } from "@/lib/authorization";
import { recordAuthorizationAuditEvent } from "@/lib/authorization/audit";
import { getOrderBalance, refreshOrderPaymentStatus, requireVersion } from "@/lib/commerce/ledger";
import { cents, money } from "@/lib/commerce/money";
import { adjustStock, CommerceError, commerceTransaction } from "@/lib/commerce/transaction";
import { revalidateWorkspacePath } from "@/lib/workspace-revalidation";

const requestSchema = z
  .object({
    orderId: z.string().min(1).max(200),
    kind: z.enum(["void", "undo"]),
    targetId: z.string().min(1).max(200).optional(),
    expectedVersion: z.number().int().positive(),
  })
  .strict();
const confirmSchema = requestSchema.extend({ reason: z.string().trim().min(3).max(500), confirmed: z.literal(true) });

async function authorize() {
  const auth = await getPermittedDashboardAuthorization("orders.delete");
  if (
    !auth ||
    !can(auth.membership, "orders.update") ||
    !can(auth.membership, "orders.payments.manage") ||
    !can(auth.membership, "orders.returns.manage")
  )
    throw new CommerceError("Order corrections require correction, edit, payment, and return permissions.");
  return auth;
}

async function loadPlan(tx: Prisma.TransactionClient, ownerId: string, input: z.infer<typeof requestSchema>) {
  const order = await tx.order.findFirstOrThrow({
    where: { id: input.orderId, ownerId },
    include: {
      items: true,
      stockMovements: true,
      payments: true,
      refunds: { where: { status: "succeeded" } },
      returns: { include: { items: true, physicalReceipts: { include: { items: true } } } },
      adjustments: { include: { items: true } },
      shipments: { include: { reversal: true } },
      shippingExpenses: true,
    },
  });
  let blocked = order.orderStatus === "Voided" ? "This order is already voided." : null;
  const resolution = input.kind === "undo" ? order.returns.find((r) => r.id === input.targetId) : undefined;
  const adjustment =
    input.kind === "undo"
      ? order.adjustments.find((a) =>
          resolution ? a.idempotencyKey === `${resolution.submissionKey}:cancel` : a.id === input.targetId,
        )
      : undefined;
  if (input.kind === "undo" && !resolution && !adjustment)
    throw new CommerceError("Resolution was not found on this order.");
  if (resolution?.reversedAt || adjustment?.reversedAt) blocked = "This resolution has already been undone.";
  const changes = new Map<string, number>();
  const values = new Map<string, Prisma.Decimal>();
  const unknownCosts = new Set<string>();
  function add(id: string | null, quantity: number, unitCost?: Prisma.Decimal.Value | null) {
    if (id && quantity) {
      changes.set(id, (changes.get(id) ?? 0) + quantity);
      if (unitCost == null) unknownCosts.add(id);
      if (unitCost != null)
        values.set(id, (values.get(id) ?? new Prisma.Decimal(0)).plus(new Prisma.Decimal(unitCost).times(quantity)));
    }
  }
  if (input.kind === "void") {
    for (const movement of order.stockMovements)
      add(
        movement.inventoryItemId,
        -movement.quantityChange,
        movement.unitCost ?? order.items.find((i) => i.id === movement.orderItemId)?.unitCost,
      );
    if (order.items.some((i) => i.inventoryItemId && !order.stockMovements.some((m) => m.orderItemId === i.id)))
      blocked = "This older order has incomplete stock history. Review its inventory before voiding it.";
  } else {
    const date = resolution?.createdAt ?? adjustment?.createdAt;
    if (!date) throw new CommerceError("Resolution date is missing.");
    const paired = adjustment?.id;
    if (
      order.returns.some((r) => !r.reversedAt && r.id !== resolution?.id && r.createdAt > date) ||
      order.adjustments.some((a) => !a.reversedAt && a.id !== paired && a.createdAt > date) ||
      order.payments.some((p) => p.createdAt > date) ||
      order.shipments.some((s) => s.shippedAt > date || (s.reversal && s.reversal.reversedAt > date)) ||
      order.shippingExpenses.some((s) => s.createdAt > date) ||
      order.returns.some(
        (r) => r.id !== resolution?.id && r.physicalReceipts.some((p) => !p.reversedAt && p.createdAt > date),
      ) ||
      order.refunds.some((r) => r.createdAt > date && r.orderReturnId !== resolution?.id && r.adjustmentId !== paired)
    )
      blocked = "Later order activity depends on this resolution. Undo the later activity first.";
    if (adjustment && adjustment.kind !== "Cancellation")
      blocked = "Only cancellation or return resolutions can be undone.";
    for (const line of adjustment?.items ?? []) {
      const item = order.items.find((i) => i.id === line.orderItemId);
      add(item?.inventoryItemId ?? null, -line.quantity, item?.unitCost);
    }
    if (resolution) {
      // Physical receipts are authoritative. Legacy sellable returns recorded receipt implicitly.
      for (const line of resolution.items) {
        const receipts = resolution.physicalReceipts
          .filter((r) => !r.reversedAt)
          .flatMap((r) => r.items)
          .filter((r) => r.orderItemId === line.orderItemId);
        if (!receipts.length && line.restock) add(line.inventoryItemId, -line.returnQuantity, line.unitCost);
      }
      for (const receipt of resolution.physicalReceipts.filter((r) => !r.reversedAt))
        for (const line of receipt.items)
          add(
            line.inventoryItemId,
            -line.restockedQuantity,
            order.stockMovements.find((m) => m.id === line.stockMovementId)?.unitCost ?? line.unitCost,
          );
    }
  }
  const inventory = await tx.inventoryItem.findMany({
    where: { ownerId, id: { in: [...changes.keys()] } },
    include: { location: true },
  });
  const stock = [...changes]
    .filter(([, quantity]) => quantity !== 0)
    .map(([id, quantity]) => {
      const item = inventory.find((i) => i.id === id);
      if (!item) blocked = "An inventory record needed for this correction no longer exists.";
      if (item && item.stock + quantity < 0)
        blocked = `${item.product} needs ${-quantity} available units to undo this change; only ${item.stock} remain at ${item.location?.name ?? "its original location"}.`;
      const valueChange = values.get(id);
      const unitCost =
        item && valueChange && !unknownCosts.has(id) ? valueChange.div(quantity) : new Prisma.Decimal(item?.cost ?? 0);
      if (
        unitCost.isNegative() ||
        (item && new Prisma.Decimal(item.cost ?? 0).times(item.stock).plus(unitCost.times(quantity)).isNegative())
      )
        blocked = "Inventory costs changed; review acquisition costs before applying this correction.";
      return {
        unitCost: unitCost.toFixed(10),
        id,
        product: item?.product ?? "Missing inventory",
        location: item?.location?.name ?? "Unassigned",
        before: item?.stock ?? 0,
        change: quantity,
        after: (item?.stock ?? 0) + quantity,
      };
    });
  const linkedRefunds = order.refunds.filter(
    (r) =>
      Boolean(resolution && r.orderReturnId === resolution.id) ||
      Boolean(adjustment && r.adjustmentId === adjustment.id),
  );
  const retainedRefund = linkedRefunds.reduce((sum, r) => sum + cents(r.amount), 0);
  const creditToRestore = adjustment
    ? cents(adjustment.merchandiseAmount) -
      cents(adjustment.discountAmount) +
      cents(adjustment.taxAmount) +
      cents(adjustment.shippingAmount)
    : 0;
  const balance = await getOrderBalance(tx, ownerId, order.id);
  return {
    order,
    resolution,
    adjustment,
    stock,
    blocked,
    retainedRefund,
    preview: {
      orderNumber: order.orderNumber,
      version: order.version,
      kind: input.kind,
      target: resolution?.returnNumber ?? (adjustment ? "Cancellation" : order.orderNumber),
      stock,
      blocked,
      refundKept: money(
        input.kind === "void" ? order.refunds.reduce((s, r) => s + cents(r.amount), 0) : retainedRefund,
      ),
      balanceAfter:
        input.kind === "void"
          ? 0
          : money(
              Math.max(
                balance.effectiveTotal +
                  creditToRestore -
                  balance.paid +
                  cents(order.reinstatedRefundAmount) +
                  retainedRefund,
                0,
              ),
            ),
    },
  };
}

export async function previewOrderCorrectionAction(raw: z.infer<typeof requestSchema>) {
  try {
    const auth = await authorize();
    const input = requestSchema.parse(raw);
    const plan = await commerceTransaction((tx) => loadPlan(tx, auth.workspaceId, input));
    requireVersion(plan.order.version, input.expectedVersion);
    return { success: true as const, preview: plan.preview };
  } catch (error) {
    if (!(error instanceof CommerceError || error instanceof z.ZodError))
      console.error("Order correction preview failed", error);
    return {
      success: false as const,
      message:
        error instanceof CommerceError ? error.message : "Could not review this correction. Refresh and try again.",
    };
  }
}

export async function applyOrderCorrectionAction(raw: z.infer<typeof confirmSchema>) {
  try {
    const auth = await authorize();
    const input = confirmSchema.parse(raw);
    await commerceTransaction(async (tx) => {
      // Lock before rebuilding the plan; the preview is never trusted for writes.
      const locked = await tx.$queryRaw<
        Array<{ id: string }>
      >`SELECT id FROM orders WHERE id=${input.orderId} AND "ownerId"=${auth.workspaceId} FOR UPDATE`;
      if (!locked.length) throw new CommerceError("Order was not found.");
      const plan = await loadPlan(tx, auth.workspaceId, input);
      requireVersion(plan.order.version, input.expectedVersion);
      if (plan.blocked) throw new CommerceError(plan.blocked);
      const now = new Date();
      for (const item of plan.stock)
        await adjustStock(tx, {
          ownerId: auth.workspaceId,
          inventoryItemId: item.id,
          quantityChange: item.change,
          ...(item.change > 0 ? { incomingUnitCost: item.unitCost } : { outgoingUnitCost: item.unitCost }),
          reason: input.kind === "void" ? "Order voided" : "Resolution undone",
          orderId: input.orderId,
          actorUserId: auth.principal.user.id,
          notes: `${plan.preview.target}: ${input.reason}`,
          idempotencyKey: `correction:${input.kind}:${input.targetId ?? input.orderId}:${item.id}`,
        });
      if (input.kind === "void") {
        await tx.order.update({
          where: { id: input.orderId },
          data: {
            orderStatus: "Voided",
            voidedAt: now,
            voidReason: input.reason,
            voidedByUserId: auth.principal.user.id,
            reservationExpiresAt: null,
            version: { increment: 1 },
          },
        });
      } else {
        if (plan.resolution) {
          await tx.orderReturn.update({
            where: { id: plan.resolution.id },
            data: { reversedAt: now, reversalReason: input.reason, reversedByUserId: auth.principal.user.id },
          });
          for (const receipt of plan.resolution.physicalReceipts.filter((r) => !r.reversedAt))
            await tx.orderReturnReceipt.update({ where: { id: receipt.id }, data: { reversedAt: now } });
        }
        if (plan.adjustment)
          await tx.orderAdjustment.update({ where: { id: plan.adjustment.id }, data: { reversedAt: now } });
        const cancellations = plan.order.adjustments.filter(
          (a) => !a.reversedAt && a.id !== plan.adjustment?.id && a.kind === "Cancellation",
        );
        const activeUnits = plan.order.items.reduce(
          (s, i) =>
            s +
            i.quantity -
            cancellations
              .flatMap((a) => a.items)
              .filter((r) => r.orderItemId === i.id)
              .reduce((s, r) => s + r.quantity, 0),
          0,
        );
        const shipped = plan.order.items.reduce((s, i) => s + i.shippedQuantity, 0);
        await tx.order.update({
          where: { id: input.orderId },
          data: {
            orderStatus: "Active",
            cancelledAt: null,
            fulfillmentStatus:
              shipped >= activeUnits ? "Fulfilled" : shipped > 0 ? "Partially Fulfilled" : "Unfulfilled",
            reinstatedRefundAmount: { increment: money(plan.retainedRefund).toFixed(2) },
            reservationExpiresAt:
              !plan.order.payments.length && shipped === 0 ? new Date(Date.now() + 7 * 86400000) : null,
            version: { increment: 1 },
          },
        });
        await refreshOrderPaymentStatus(tx, auth.workspaceId, input.orderId);
      }
      await recordAuthorizationAuditEvent(
        {
          workspaceId: auth.workspaceId,
          membershipId: auth.membership.id,
          actorUserId: auth.principal.user.id,
          action: input.kind === "void" ? "order.void" : "order.resolution.undo",
          targetType: "Order",
          targetId: input.orderId,
          metadata: {
            reason: input.reason,
            targetId: input.targetId ?? input.orderId,
            stock: plan.stock,
            refundsPreserved: money(plan.retainedRefund),
          },
        },
        tx,
      );
    });
    for (const path of [
      "/dashboard/orders",
      `/dashboard/orders/${input.orderId}/edit`,
      "/dashboard/inventory",
      "/dashboard/commerce-analytics",
    ])
      revalidateWorkspacePath(auth.membership.workspaceSlug, path);
    return { success: true as const };
  } catch (error) {
    if (!(error instanceof CommerceError || error instanceof z.ZodError))
      console.error("Order correction failed", error);
    return {
      success: false as const,
      message: error instanceof CommerceError ? error.message : "Correction could not be saved. Refresh and try again.",
    };
  }
}
