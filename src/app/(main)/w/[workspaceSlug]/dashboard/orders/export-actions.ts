"use server";

import { can, getPermittedDashboardAuthorization } from "@/lib/authorization";

import { getOrderTableItems } from "./_lib/order-data";

export async function getAllOrderExportRowsAction() {
  const authorization = await getPermittedDashboardAuthorization("orders.view");
  if (!authorization || !can(authorization.membership, "reports.export"))
    throw new Error("You do not have permission to export orders.");
  return getOrderTableItems(authorization.workspaceId, { all: true });
}
