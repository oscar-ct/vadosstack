import { Prisma } from "@prisma/client";

import { parseInventoryVisibility } from "@/lib/commerce/inventory-filter";
import { prisma } from "@/lib/prisma";

import type { InventoryStockRules } from "./inventory-data";

export type InventoryPageParams = {
  q?: string;
  page?: string;
  pageSize?: string;
  visibility?: string;
  sort?: string;
  status?: string;
  category?: string;
  location?: string;
};

/** Filter and sort the entire workspace before taking one page. */
export async function getInventoryPage(ownerId: string, params: InventoryPageParams, rules: InventoryStockRules) {
  const pageSize = [20, 30, 40, 50].includes(Number(params.pageSize)) ? Number(params.pageSize) : 20;
  const requestedPage = Math.max(1, Math.min(1_000_000_000, Math.trunc(Number(params.page)) || 1));
  const visibility = parseInventoryVisibility(params.visibility);
  const q = (params.q ?? "").trim().slice(0, 200);
  const category = (params.category ?? "all").slice(0, 100);
  const location = (params.location ?? "all").slice(0, 100);
  const requestedStatus = params.status ?? "all";
  const status = ["In Stock", "Low Stock", "Critical", "Out of Stock", "Archived"].includes(requestedStatus)
    ? requestedStatus
    : "all";
  const columns: Record<string, Prisma.Sql> = {
    product: Prisma.sql`product`,
    sku: Prisma.sql`sku`,
    stock: Prisma.sql`stock`,
    sold: Prisma.sql`sold`,
    cost: Prisma.sql`cost`,
    value: Prisma.sql`value`,
    status: Prisma.sql`status`,
    location: Prisma.sql`location`,
  };
  const [key, direction] = (params.sort ?? "value-desc").split("-");
  const sort =
    Object.hasOwn(columns, key) && ["asc", "desc"].includes(direction) ? `${key}-${direction}` : "value-desc";
  const [sortKey, sortDirection] = sort.split("-");
  const ordering = Prisma.sql`${columns[sortKey]} ${sortDirection === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`}, id ASC`;
  const filters = [Prisma.sql`TRUE`];
  if (visibility !== "all")
    filters.push(Prisma.sql`"itemStatus" = ${visibility === "archived" ? "Inactive" : "Active"}`);
  if (q)
    filters.push(
      Prisma.sql`(strpos(lower(product), lower(${q})) > 0 OR strpos(lower(sku), lower(${q})) > 0 OR strpos(lower(category), lower(${q})) > 0 OR strpos(lower(location), lower(${q})) > 0)`,
    );
  if (category !== "all") filters.push(Prisma.sql`category = ${category}`);
  if (location !== "all") filters.push(Prisma.sql`location = ${location}`);
  if (status !== "all") filters.push(Prisma.sql`status = ${status}`);
  const [result] = await prisma.$queryRaw<Array<{ total: bigint; ids: string[] }>>`
    WITH records AS (
      SELECT i.id, i.product, COALESCE(i.sku, '') AS sku, i.stock, i.cost, i."itemStatus",
        i.stock * i."unitPrice" AS value, COALESCE(c.name, 'Uncategorized') AS category,
        COALESCE(l.name, 'Unassigned') AS location,
        COALESCE((SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id=oi."orderId"
          WHERE oi."inventoryItemId"=i.id AND oi."ownerId"=${ownerId} AND o."ownerId"=${ownerId} AND o."orderStatus"='Active'), 0) AS sold,
        CASE WHEN i."itemStatus"='Inactive' THEN 'Archived'
          WHEN i.stock<=0 THEN ${rules.includeOutOfStock ? "Out of Stock" : "Critical"}
          WHEN NOT ${rules.autoRestockAlerts} THEN 'In Stock'
          WHEN i.stock<=LEAST(CASE WHEN i."reorderPoint">0 THEN i."reorderPoint" ELSE ${rules.lowStockThreshold} END, ${rules.criticalStockThreshold}) THEN 'Critical'
          WHEN i.stock<=CASE WHEN i."reorderPoint">0 THEN i."reorderPoint" ELSE ${rules.lowStockThreshold} END THEN 'Low Stock'
          ELSE 'In Stock' END AS status
      FROM inventory_items i LEFT JOIN inventory_categories c ON c.id=i."categoryId"
      LEFT JOIN inventory_locations l ON l.id=i."locationId" WHERE i."ownerId"=${ownerId}
    ), filtered AS (SELECT * FROM records WHERE ${Prisma.join(filters, " AND ")}),
    totals AS (SELECT COUNT(*) AS total FROM filtered)
    SELECT total, ARRAY(SELECT id FROM filtered ORDER BY ${ordering}
      LIMIT ${pageSize} OFFSET (LEAST(${requestedPage}::bigint, GREATEST(1, CEIL(total::numeric/${pageSize})))::bigint-1)*${pageSize}) AS ids
    FROM totals
  `;
  const total = Number(result.total);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return {
    ids: result.ids,
    total,
    page: Math.min(requestedPage, pages),
    pageSize,
    pages,
    q,
    visibility,
    sort,
    status,
    category,
    location,
  };
}
