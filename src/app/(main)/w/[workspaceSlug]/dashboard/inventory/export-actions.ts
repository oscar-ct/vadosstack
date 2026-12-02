"use server";

import { can, getPermittedDashboardAuthorization } from "@/lib/authorization";

import { getInventoryItems } from "./_lib/inventory-data";

export async function getAllInventoryExportRowsAction() {
  const authorization = await getPermittedDashboardAuthorization("inventory.view");
  if (!authorization || !can(authorization.membership, "reports.export"))
    throw new Error("You do not have permission to export inventory.");

  return getInventoryItems(authorization.workspaceId, { visibility: "all", exportAll: true });
}
