import { Boxes, Plus, Settings2 } from "lucide-react";

import { AuthRequiredState } from "@/components/auth-required-state";
import { PermissionDisabledButton } from "@/components/permission-disabled-button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { can, getPermittedDashboardAuthorization } from "@/lib/authorization";
import { getInventoryLosses } from "@/lib/commerce/inventory-losses";
import { getInventoryOnHand } from "@/lib/commerce/inventory-on-hand";

import { InventoryItemDialog } from "./_components/inventory-actions";
import { InventoryActionsMenu } from "./_components/inventory-actions-menu";
import { InventoryOnHandSummary } from "./_components/inventory-on-hand-summary";
import { type InventoryItem, InventoryTable } from "./_components/inventory-table";
import { getInventoryItems, getInventoryOptions, getInventoryStockRules } from "./_lib/inventory-data";
import { getInventoryPage, type InventoryPageParams } from "./_lib/inventory-page";

function getUniqueOptions(items: InventoryItem[], key: "category" | "location") {
  return Array.from(new Set(items.map((item) => item[key]))).sort();
}

function mergeOptions(...optionSets: string[][]) {
  return Array.from(new Set(optionSets.flat().filter(Boolean))).sort();
}

export default async function Page({ searchParams }: { searchParams: Promise<InventoryPageParams> }) {
  const authorization = await getPermittedDashboardAuthorization("inventory.view");

  if (!authorization) {
    return (
      <AuthRequiredState
        title="Sign in to view inventory"
        description="Inventory records are private to each signed-in account."
      />
    );
  }
  const workspaceId = authorization.workspaceId;
  const canExport = can(authorization.membership, "reports.export");
  const canManage = can(authorization.membership, "inventory.manage");

  const params = await searchParams;
  const [inventoryOptions, stockRules, onHand, losses] = await Promise.all([
    getInventoryOptions(workspaceId),
    getInventoryStockRules(workspaceId),
    getInventoryOnHand(workspaceId),
    getInventoryLosses(workspaceId),
  ]);
  const pagination = await getInventoryPage(workspaceId, params, stockRules);
  const { q, visibility } = pagination;
  const inventoryItems = await getInventoryItems(workspaceId, { ids: pagination.ids });
  const categories = mergeOptions(inventoryOptions.categories, getUniqueOptions(inventoryItems, "category"));
  const locations = mergeOptions(inventoryOptions.locations, getUniqueOptions(inventoryItems, "location"));

  return (
    <Card className="md:overflow-visible">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid max-w-2xl gap-2">
            <CardTitle className="flex items-center gap-2 leading-none">
              <span className="text-xl">Inventory</span>
              <div className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Boxes className="size-4 text-muted-foreground" />
              </div>
            </CardTitle>
            <CardDescription>Manage inventory and track stock levels.</CardDescription>
          </div>
          <CardAction className="flex flex-wrap items-center gap-2">
            {canManage ? (
              <InventoryItemDialog
                categories={inventoryOptions.categories}
                locations={inventoryOptions.locations}
                stockRules={stockRules}
              />
            ) : null}
            {canManage ? (
              <InventoryActionsMenu
                items={inventoryItems}
                categories={inventoryOptions.categoryDetails}
                locations={inventoryOptions.locationDetails}
                stockRules={stockRules}
              />
            ) : null}
            {!canManage ? (
              <>
                <PermissionDisabledButton size="sm" reason="Your role can view inventory but cannot add items.">
                  <Plus />
                  Add item
                </PermissionDisabledButton>
                <PermissionDisabledButton
                  size="sm"
                  variant="outline"
                  reason="Your role cannot change inventory settings."
                  aria-label="Inventory actions unavailable"
                >
                  <Settings2 />
                  Inventory actions
                </PermissionDisabledButton>
              </>
            ) : null}
            {canExport ? <div id="inventory-export-action" /> : null}
          </CardAction>
        </div>
      </CardHeader>
      <CardContent>
        <InventoryOnHandSummary data={onHand} losses={losses} />
        <InventoryTable
          key={`${visibility}:${q}:${pagination.status}:${pagination.category}:${pagination.location}:${pagination.sort}:${pagination.pageSize}:${pagination.page}`}
          pagination={pagination}
          canExport={canExport}
          canManage={canManage}
          categories={categories}
          exportSlotId={canExport ? "inventory-export-action" : undefined}
          items={inventoryItems}
          locations={locations}
          query={q}
          stockRules={stockRules}
          visibility={visibility}
        />
      </CardContent>
    </Card>
  );
}
