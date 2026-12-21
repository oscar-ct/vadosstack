import type { OrderTableItem } from "@/app/(main)/w/[workspaceSlug]/dashboard/orders/_components/orders-table";

export type OrderFilter = "all" | "needs-action" | "fulfillment" | "returns" | "completed" | "cancelled";
export type OrderSort =
  | "customer-asc"
  | "customer-desc"
  | "collected-asc"
  | "collected-desc"
  | "discounts-asc"
  | "discounts-desc"
  | "newest"
  | "oldest"
  | "order-asc"
  | "order-desc"
  | "status-asc"
  | "status-desc"
  | "total-asc"
  | "total-desc";

export function matchesOrderFilter(order: OrderTableItem, filter: OrderFilter) {
  if (filter === "all") return true;
  if (filter === "cancelled") return order.orderStatus === "Cancelled" || order.orderStatus === "Voided";
  if (order.orderStatus === "Voided") return false;
  if (filter === "needs-action")
    return (
      (order.summary?.refundDue ?? order.creditOwed) > 0 ||
      (order.summary?.pendingRefund ?? 0) > 0 ||
      (order.orderStatus === "Active" && order.nextAction !== "Complete")
    );
  if (filter === "returns")
    return order.summary
      ? order.summary.hasReturnActivity ||
          order.summary.refunded > 0 ||
          order.summary.refundDue > 0 ||
          order.summary.pendingRefund > 0
      : Boolean(order.returnNumber) || order.creditOwed > 0.001;
  if (order.orderStatus !== "Active") return false;
  if (filter === "fulfillment") return order.nextAction === "Fulfill items";
  if (filter === "completed") return order.nextAction === "Complete";
  return true;
}

export function sortOrders(orders: OrderTableItem[], sortValue: OrderSort) {
  return [...orders].sort((left, right) => compare(left, right) || left.id.localeCompare(right.id));

  function compare(left: OrderTableItem, right: OrderTableItem) {
    const leftTime = new Date(left.orderedAt).getTime();
    const rightTime = new Date(right.orderedAt).getTime();

    if (sortValue === "customer-asc") return left.customerName.localeCompare(right.customerName);
    if (sortValue === "customer-desc") return right.customerName.localeCompare(left.customerName);
    if (sortValue === "oldest") return leftTime - rightTime;
    if (sortValue === "total-asc") return left.originalValue - right.originalValue;
    if (sortValue === "total-desc") return right.originalValue - left.originalValue;
    if (sortValue === "discounts-asc")
      return (
        left.discounts -
        (left.summary?.refundDue ?? left.creditOwed) -
        (right.discounts - (right.summary?.refundDue ?? right.creditOwed))
      );
    if (sortValue === "discounts-desc")
      return (
        right.discounts -
        (right.summary?.refundDue ?? right.creditOwed) -
        (left.discounts - (left.summary?.refundDue ?? left.creditOwed))
      );
    if (sortValue === "collected-asc") return left.collected - right.collected;
    if (sortValue === "collected-desc") return right.collected - left.collected;
    if (sortValue === "order-asc")
      return left.orderNumber.localeCompare(right.orderNumber, undefined, { numeric: true });
    if (sortValue === "order-desc")
      return right.orderNumber.localeCompare(left.orderNumber, undefined, { numeric: true });
    if (sortValue === "status-asc") {
      return `${left.paymentStatus} ${left.fulfillmentStatus}`.localeCompare(
        `${right.paymentStatus} ${right.fulfillmentStatus}`,
      );
    }
    if (sortValue === "status-desc") {
      return `${right.paymentStatus} ${right.fulfillmentStatus}`.localeCompare(
        `${left.paymentStatus} ${left.fulfillmentStatus}`,
      );
    }
    return rightTime - leftTime;
  }
}

export type OrderPageParams = { q?: string; page?: string; pageSize?: string; status?: string; sort?: string };
const filters: OrderFilter[] = ["all", "needs-action", "fulfillment", "returns", "completed", "cancelled"];
const sorts: OrderSort[] = [
  "customer-asc",
  "customer-desc",
  "collected-asc",
  "collected-desc",
  "discounts-asc",
  "discounts-desc",
  "newest",
  "oldest",
  "order-asc",
  "order-desc",
  "status-asc",
  "status-desc",
  "total-asc",
  "total-desc",
];

/** Calculate workflow groups over all search matches, then filter, sort and take one page. */
export function paginateOrders(orders: OrderTableItem[], params: OrderPageParams) {
  const status = filters.includes(params.status as OrderFilter) ? (params.status as OrderFilter) : "all";
  const sort = sorts.includes(params.sort as OrderSort) ? (params.sort as OrderSort) : "newest";
  const pageSize = [20, 30, 40, 50].includes(Number(params.pageSize)) ? Number(params.pageSize) : 20;
  const requestedPage = Math.max(1, Math.min(1_000_000_000, Math.trunc(Number(params.page)) || 1));
  const counts = Object.fromEntries(
    filters.map((filter) => [filter, orders.filter((order) => matchesOrderFilter(order, filter)).length]),
  ) as Record<OrderFilter, number>;
  const filtered = sortOrders(
    orders.filter((order) => matchesOrderFilter(order, status)),
    sort,
  );
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pages);
  return {
    orders: filtered.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, pageSize, total, pages, status, sort, counts },
  };
}
export type OrderPagination = ReturnType<typeof paginateOrders>["pagination"];
