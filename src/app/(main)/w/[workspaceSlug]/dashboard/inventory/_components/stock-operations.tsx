"use client";

import * as React from "react";

import {
  ArrowRight,
  ArrowRightLeft,
  ClipboardCheck,
  PackageMinus,
  PackagePlus,
  SearchX,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";

import { useBusinessTimeZone } from "@/components/business-time";
import { InventoryPicker } from "@/components/inventory-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useWorkspaceRouter } from "@/components/workspace-path-provider";
import { businessDateKey } from "@/lib/business-time";
import { previewStockAdjustment, type StockAdjustmentKind } from "@/lib/commerce/stock-adjustment";
import { amountSchema } from "@/lib/commerce/validation";
import { cn } from "@/lib/utils";

import { searchStockInventoryAction } from "../picker-actions";
import { adjustInventoryStockAction, getStockTransferLocationsAction } from "../stock-actions";
import type { InventoryItem } from "./inventory-table";

const actions = {
  Receive: {
    title: "Receive stock",
    description: "Record a delivery",
    quantityLabel: "Units received",
    help: "Add this quantity to the available stock.",
    note: "e.g. Supplier delivery #1042",
    icon: PackagePlus,
  },
  Count: {
    title: "Correct count",
    description: "Set the final available count",
    quantityLabel: "New available count",
    help: "Enter the final number available for new orders. Exclude units already reserved for open orders.",
    note: "e.g. Shelf count confirmed one available monitor",
    icon: ClipboardCheck,
  },
  Damage: {
    title: "Remove damaged stock",
    description: "Subtract unusable units",
    quantityLabel: "Units to remove",
    help: "Remove this many damaged or unusable units from available stock.",
    note: "e.g. Two units damaged in storage",
    icon: PackageMinus,
  },
  Lost: {
    title: "Remove lost stock",
    description: "Record missing inventory",
    quantityLabel: "Units to remove",
    help: "Remove units that cannot be located after checking inventory.",
    note: "e.g. Missing during the October warehouse count",
    icon: SearchX,
  },
  Stolen: {
    title: "Remove stolen stock",
    description: "Record inventory theft",
    quantityLabel: "Units to remove",
    help: "Remove units believed or confirmed to have been stolen.",
    note: "e.g. Incident report or other theft reference",
    icon: ShieldAlert,
  },
  Transfer: {
    title: "Move stock",
    description: "Move units to another location",
    quantityLabel: "Units to move",
    help: "Subtract units here and add them to the destination below.",
    note: "e.g. Moved from storage to the showroom",
    icon: ArrowRightLeft,
  },
} as const;

const kinds: StockAdjustmentKind[] = ["Receive", "Count", "Damage", "Lost", "Stolen", "Transfer"];

type TransferDestination = Awaited<ReturnType<typeof getStockTransferLocationsAction>>[number];
type AdjustmentPayload = Omit<Parameters<typeof adjustInventoryStockAction>[0], "submissionKey">;
type AdjustmentReview = {
  payload: AdjustmentPayload;
  product: string;
  location: string;
  before: number;
  after: number;
  change: number;
  destination?: TransferDestination;
};

const steps = ["Action", "Details", "Review"] as const;

export function StockOperations({
  items,
  renderTrigger,
}: {
  items: InventoryItem[];
  renderTrigger: (begin: () => void) => React.ReactNode;
}) {
  const router = useWorkspaceRouter();
  const id = React.useId();
  const timeZone = useBusinessTimeZone();
  const [supplierName, setSupplierName] = React.useState("");
  const [purchasedOn, setPurchasedOn] = React.useState("");
  const [reference, setReference] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [step, setStep] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const saving = React.useRef(false);
  const [itemId, setItemId] = React.useState("");
  const [kind, setKind] = React.useState<StockAdjustmentKind>("Receive");
  const [receiptType, setReceiptType] = React.useState<"Purchase" | "Other">("Purchase");
  const [acquisitionCost, setAcquisitionCost] = React.useState("");
  const [quantity, setQuantity] = React.useState("");
  const [destinationId, setDestinationId] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [error, setError] = React.useState("");
  const [review, setReview] = React.useState<AdjustmentReview | null>(null);
  const attempt = React.useRef<{ signature: string; key: string } | null>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  type StockItem = Pick<
    InventoryItem,
    "id" | "product" | "sku" | "category" | "location" | "stock" | "unitPrice" | "cost" | "updatedAt" | "itemStatus"
  >;
  const [pickedItem, setPickedItem] = React.useState<StockItem>();
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const item = pickedItem?.id === itemId ? pickedItem : items.find((entry) => entry.id === itemId);
  const config = actions[kind];
  const [transferLookup, setTransferLookup] = React.useState<{
    itemId: string;
    items: TransferDestination[];
    loading: boolean;
    error: string;
  }>({ itemId: "", items: [], loading: false, error: "" });
  const lookupVersion = React.useRef(0);
  const destinations = transferLookup.itemId === itemId ? transferLookup.items : [];
  const destination = destinations.find((entry) => entry.id === destinationId);
  const preview = item && quantity.trim() ? previewStockAdjustment(kind, item.stock, Number(quantity)) : null;
  const detailsValid = Boolean(
    item?.updatedAt &&
      preview?.valid &&
      (notes.trim() || (kind === "Receive" && receiptType === "Purchase")) &&
      (kind !== "Receive" ||
        receiptType === "Other" ||
        (acquisitionCost.trim() !== "" && amountSchema.safeParse(Number(acquisitionCost)).success && purchasedOn)) &&
      (kind !== "Transfer" ||
        (destination && !destination.ambiguous && !transferLookup.loading && !transferLookup.error)),
  );
  const staleReview = Boolean(review && item?.updatedAt !== review.payload.expectedUpdatedAt);
  const selectClass =
    "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

  function begin(selectedId = "") {
    if (saving.current) return;
    lookupVersion.current++;
    setSupplierName(items.find((entry) => entry.id === selectedId)?.vendor ?? "");
    setPurchasedOn(businessDateKey(new Date(), timeZone));
    setReference("");
    setReceiptType("Purchase");
    setAcquisitionCost(
      Number(
        items.find((entry) => entry.id === selectedId)?.lastPurchaseCost ??
          items.find((entry) => entry.id === selectedId)?.cost ??
          0,
      ).toFixed(2),
    );
    setPickedItem(undefined);
    setItemId(selectedId);
    setKind("Receive");
    setQuantity("");
    setDestinationId("");
    setNotes("");
    setError("");
    setReview(null);
    setTransferLookup({ itemId: "", items: [], loading: false, error: "" });
    setStep(0);
    setOpen(true);
  }

  React.useEffect(() => {
    function openAdjustment(event: Event) {
      const selectedId = (event as CustomEvent<{ itemId: string; receive?: boolean }>).detail?.itemId;
      if (!items.some((entry) => entry.id === selectedId) || saving.current) return;
      lookupVersion.current++;
      setSupplierName(items.find((entry) => entry.id === selectedId)?.vendor ?? "");
      setPurchasedOn(businessDateKey(new Date(), timeZone));
      setReference("");
      setReceiptType("Purchase");
      setAcquisitionCost(
        Number(
          items.find((entry) => entry.id === selectedId)?.lastPurchaseCost ??
            items.find((entry) => entry.id === selectedId)?.cost ??
            0,
        ).toFixed(2),
      );
      setPickedItem(undefined);
      setItemId(selectedId);
      setKind("Receive");
      setQuantity("");
      setDestinationId("");
      setNotes("");
      setError("");
      setReview(null);
      setTransferLookup({ itemId: "", items: [], loading: false, error: "" });
      setStep((event as CustomEvent<{ receive?: boolean }>).detail?.receive ? 1 : 0);
      setOpen(true);
    }
    window.addEventListener("inventory:adjust-stock", openAdjustment);
    return () => window.removeEventListener("inventory:adjust-stock", openAdjustment);
  }, [items, timeZone]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Step changes intentionally refocus the heading for keyboard and screen reader navigation.
  React.useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => heading.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open, step]);

  async function loadDestinations(sourceId: string) {
    const version = ++lookupVersion.current;
    setTransferLookup({ itemId: sourceId, items: [], loading: true, error: "" });
    try {
      const options = await getStockTransferLocationsAction(sourceId);
      if (version === lookupVersion.current)
        setTransferLookup({ itemId: sourceId, items: options, loading: false, error: "" });
    } catch (failure) {
      if (version === lookupVersion.current)
        setTransferLookup({
          itemId: sourceId,
          items: [],
          loading: false,
          error: failure instanceof Error ? failure.message : "Destinations could not be loaded.",
        });
    }
  }

  function changeKind(next: StockAdjustmentKind) {
    lookupVersion.current++;
    setKind(next);
    setQuantity("");
    setDestinationId("");
    setReview(null);
    setError("");
    if (next === "Transfer" && itemId) void loadDestinations(itemId);
  }

  function changeItem(selected: StockItem) {
    const next = selected.id;
    setPickedItem(selected);
    lookupVersion.current++;
    setItemId(next);
    setAcquisitionCost(Number(selected.cost).toFixed(2));
    setSupplierName(items.find((entry) => entry.id === next)?.vendor ?? "");
    setQuantity("");
    setDestinationId("");
    setNotes("");
    setReview(null);
    setError("");
    if (kind === "Transfer" && next) void loadDestinations(next);
  }

  function reviewDetails() {
    if (!detailsValid || !item?.updatedAt || !preview?.valid) return;
    setReview({
      payload: {
        inventoryItemId: item.id,
        expectedUpdatedAt: item.updatedAt,
        kind,
        quantity: Number(quantity),
        ...(kind === "Transfer" ? { destinationLocationId: destinationId } : {}),
        ...(kind === "Receive"
          ? {
              receiptType,
              ...(receiptType === "Purchase"
                ? {
                    acquisitionUnitCost: Number(acquisitionCost),
                    supplierName: supplierName.trim(),
                    purchasedOn,
                    reference: reference.trim(),
                  }
                : {}),
            }
          : {}),
        notes: notes.trim() || "Purchase received",
      },
      product: item.product,
      location: item.location,
      before: preview.available,
      after: preview.after,
      change: preview.change,
      ...(kind === "Transfer" && destination ? { destination: { ...destination } } : {}),
    });
    setError("");
    setStep(2);
  }

  async function saveReview() {
    if (saving.current || !review || (staleReview && !error)) return;
    const signature = JSON.stringify(review.payload);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      // Submit exactly the reviewed values. The server rechecks version, availability,
      // destination eligibility, and idempotency in one transaction.
      await adjustInventoryStockAction({ ...review.payload, submissionKey: attempt.current.key });
      attempt.current = null;
      const resultLabel = {
        Receive: "Stock added",
        Count: "Count saved",
        Damage: "Damaged stock removed",
        Lost: "Lost stock removed",
        Stolen: "Stolen stock removed",
        Transfer: "Stock moved",
      }[review.payload.kind];
      const message = `${resultLabel} for ${review.product}.`;
      toast.success(message);
      setOpen(false);
      setReview(null);
      setQuantity("");
      setDestinationId("");
      setNotes("");
      lookupVersion.current++;
      router.refresh();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Stock could not be updated.";
      setError(message);
      toast.error(message);
      router.refresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const unitWord = review?.payload.quantity === 1 ? "unit" : "units";
  const confirmation = review
    ? review.payload.kind === "Count"
      ? `Set available stock to ${review.payload.quantity.toLocaleString()}`
      : review.payload.kind === "Receive"
        ? `Receive ${review.payload.quantity.toLocaleString()} ${unitWord}`
        : review.payload.kind === "Transfer"
          ? `Move ${review.payload.quantity.toLocaleString()} ${unitWord}`
          : `Remove ${review.payload.quantity.toLocaleString()} ${review.payload.kind.toLowerCase()} ${unitWord}`
    : "Confirm adjustment";

  return (
    <>
      {renderTrigger(() => begin())}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (saving.current) return;
          setOpen(next);
          if (!next) lookupVersion.current++;
        }}
      >
        <DialogContent
          allowAutoFocus
          disableOutsideClose={busy}
          showCloseButton={!busy}
          className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-auto sm:max-h-[90svh] sm:w-[calc(100vw-3rem)] sm:max-w-2xl sm:rounded-xl"
        >
          <DialogHeader className="shrink-0 gap-3 border-b px-5 py-4 pr-12 sm:px-6">
            <DialogTitle>{kind === "Receive" && step > 0 ? "Receive stock" : "Adjust stock"}</DialogTitle>
            <DialogDescription>
              {step === 0
                ? "Choose the product, location, and what changed."
                : step === 1
                  ? kind === "Receive"
                    ? "Record the quantity, purchase cost, and supplier for this receipt."
                    : "Enter the quantity and a reference for this adjustment."
                  : "Check the balances before recording this change."}
            </DialogDescription>
            <ol aria-label="Adjustment steps" className="flex items-center gap-3 text-xs">
              {steps.map((label, index) => (
                <li
                  key={label}
                  aria-current={step === index ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-1.5",
                    step === index ? "font-medium text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-5 items-center justify-center rounded-full border tabular-nums",
                      step === index && "border-foreground bg-foreground text-background",
                    )}
                  >
                    {index + 1}
                  </span>
                  {label}
                </li>
              ))}
            </ol>
            {step > 0 && item ? (
              <div className="grid gap-1 rounded-lg bg-muted/50 px-3 py-2">
                <p className="break-words font-medium text-foreground text-sm">{item.product}</p>
                <p className="break-words text-xs">
                  {item.sku || "No SKU"} · {item.location} · {step === 2 && review ? review.before : item.stock}{" "}
                  available
                </p>
              </div>
            ) : null}
          </DialogHeader>
          <form
            className="flex min-h-0 flex-1 flex-col"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (saving.current) return;
              if (step === 0 && item?.updatedAt) setStep(1);
              else if (step === 1) reviewDetails();
              else if (step === 2) void saveReview();
            }}
          >
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
              <fieldset disabled={busy} className="grid min-w-0 gap-5 disabled:opacity-70">
                <h3 ref={heading} tabIndex={-1} className="font-semibold text-base outline-none">
                  {step === 0
                    ? "What changed?"
                    : step === 1
                      ? config.title
                      : kind === "Receive"
                        ? "Review receipt"
                        : "Review adjustment"}
                </h3>
                {step === 0 ? (
                  <>
                    <div className="grid min-w-0 gap-2">
                      <Label htmlFor={`${id}-product`}>Product and current location</Label>
                      <InventoryPicker
                        id={`${id}-product`}
                        items={items}
                        selected={item}
                        open={pickerOpen}
                        onOpenChange={setPickerOpen}
                        onSelect={changeItem}
                        showPrice={false}
                        loadItems={searchStockInventoryAction}
                        disabled={busy}
                      />
                      {item?.itemStatus === "Inactive" ? (
                        <p className="text-muted-foreground text-xs">Archived record</p>
                      ) : null}
                    </div>
                    <fieldset className="grid gap-2">
                      <legend className="mb-2 font-medium text-sm">Action</legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {kinds.map((choice) => {
                          const option = actions[choice];
                          const Icon = option.icon;
                          return (
                            <div key={choice} className="relative">
                              <input
                                className="peer sr-only"
                                type="radio"
                                id={`${id}-${choice}`}
                                name="stock-action"
                                value={choice}
                                checked={kind === choice}
                                onChange={() => changeKind(choice)}
                              />
                              <label
                                htmlFor={`${id}-${choice}`}
                                className="flex h-full cursor-pointer items-start gap-2 rounded-lg border p-3 peer-checked:border-foreground peer-checked:bg-muted/60 peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
                              >
                                <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                                <span className="grid gap-1">
                                  <span className="font-medium text-sm">{option.title}</span>
                                  <span className="text-muted-foreground text-xs">{option.description}</span>
                                </span>
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    </fieldset>
                  </>
                ) : null}
                {step === 1 ? (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor={`${id}-quantity`}>{config.quantityLabel}</Label>
                      <Input
                        id={`${id}-quantity`}
                        name="quantity"
                        type="number"
                        min={kind === "Count" ? 0 : 1}
                        max={1_000_000}
                        step="1"
                        value={quantity}
                        onChange={(event) => {
                          setQuantity(event.target.value);
                          setReview(null);
                          setError("");
                        }}
                        aria-describedby={`${id}-quantity-help`}
                        aria-invalid={preview && !preview.valid ? true : undefined}
                        required
                        placeholder={kind === "Count" ? "Final available total" : "Number of units"}
                      />
                      <p id={`${id}-quantity-help`} className="text-muted-foreground text-xs">
                        {config.help}
                      </p>
                      {preview && !preview.valid ? (
                        <p role="alert" className="text-destructive text-sm">
                          {preview.error}
                        </p>
                      ) : null}
                    </div>
                    {kind === "Receive" ? (
                      <div className="grid gap-3 rounded-lg border p-3">
                        <Label htmlFor={`${id}-receipt-type`}>Receipt type</Label>
                        <select
                          id={`${id}-receipt-type`}
                          className={selectClass}
                          value={receiptType}
                          onChange={(e) => setReceiptType(e.target.value as "Purchase" | "Other")}
                        >
                          <option value="Purchase">Purchased stock</option>
                          <option value="Other">Other receipt — no new spending</option>
                        </select>
                        {receiptType === "Purchase" ? (
                          <>
                            <Label htmlFor={`${id}-acquisition-cost`}>Acquisition cost per unit ($)</Label>
                            <Input
                              id={`${id}-acquisition-cost`}
                              type="number"
                              min="0"
                              max="1000000"
                              step="0.01"
                              value={acquisitionCost}
                              onChange={(e) => setAcquisitionCost(e.target.value)}
                              required
                            />
                            <p className="text-muted-foreground text-xs">
                              Include purchase tax and allocated delivery costs. Updates average unit cost
                              automatically.
                            </p>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="grid gap-2">
                                <Label htmlFor={`${id}-supplier`}>Supplier</Label>
                                <Input
                                  id={`${id}-supplier`}
                                  value={supplierName}
                                  maxLength={200}
                                  onChange={(e) => setSupplierName(e.target.value)}
                                />
                              </div>
                              <div className="grid gap-2">
                                <Label htmlFor={`${id}-purchase-date`}>Purchase date</Label>
                                <Input
                                  id={`${id}-purchase-date`}
                                  type="date"
                                  value={purchasedOn}
                                  onChange={(e) => setPurchasedOn(e.target.value)}
                                  required
                                />
                              </div>
                            </div>
                            <div className="grid gap-2">
                              <Label htmlFor={`${id}-reference`}>Receipt / reference</Label>
                              <Input
                                id={`${id}-reference`}
                                value={reference}
                                maxLength={200}
                                onChange={(e) => setReference(e.target.value)}
                              />
                            </div>
                          </>
                        ) : (
                          <p className="text-muted-foreground text-xs">
                            Adds stock at zero acquisition cost without increasing lifetime investment. Explain the
                            receipt below.
                          </p>
                        )}
                      </div>
                    ) : null}
                    {kind === "Transfer" ? (
                      <div className="grid gap-2">
                        <Label htmlFor={`${id}-destination`}>Move to</Label>
                        <select
                          id={`${id}-destination`}
                          name="destinationLocationId"
                          className={selectClass}
                          value={destinationId}
                          onChange={(event) => {
                            setDestinationId(event.target.value);
                            setReview(null);
                            setError("");
                          }}
                          required
                          disabled={!item || transferLookup.loading || !destinations.length}
                        >
                          <option value="">
                            {transferLookup.loading ? "Loading destinations…" : "Choose a destination…"}
                          </option>
                          {destinations.map((entry) => (
                            <option key={entry.id} value={entry.id} disabled={entry.ambiguous}>
                              {entry.location}
                              {entry.ambiguous
                                ? " · Duplicate items need review"
                                : entry.createsItem
                                  ? " · New location for this product"
                                  : ` · ${entry.stock} available`}
                            </option>
                          ))}
                        </select>
                        <p className="text-muted-foreground text-xs">
                          {transferLookup.error
                            ? transferLookup.error
                            : transferLookup.loading
                              ? "Loading other locations…"
                              : destinations.length
                                ? "Choose a destination location. We will create its inventory record if needed."
                                : "No other locations are available. Add a location under Manage first."}
                        </p>
                        {transferLookup.error ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              if (item) void loadDestinations(item.id);
                            }}
                          >
                            Retry destinations
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="grid gap-2">
                      <Label htmlFor={`${id}-notes`}>
                        {kind === "Receive" && receiptType === "Purchase"
                          ? "Notes (optional)"
                          : "Reference or reason (required)"}
                      </Label>
                      <Input
                        id={`${id}-notes`}
                        name="notes"
                        value={notes}
                        onChange={(event) => {
                          setNotes(event.target.value);
                          setReview(null);
                          setError("");
                        }}
                        placeholder={config.note}
                        maxLength={1000}
                        required={!(kind === "Receive" && receiptType === "Purchase")}
                      />
                    </div>
                  </>
                ) : null}
                {step === 2 && review ? (
                  <>
                    {review.payload.receiptType === "Purchase" ? (
                      <p className="rounded-lg border p-3 text-sm">
                        Purchase total: $
                        {(review.payload.quantity * (review.payload.acquisitionUnitCost ?? 0)).toFixed(2)} ·{" "}
                        {review.payload.quantity} × ${(review.payload.acquisitionUnitCost ?? 0).toFixed(2)}
                        <span className="mt-2 block text-xs">
                          Average unit cost: ${item?.cost.toFixed(2)} → $
                          {(
                            (review.before * (item?.cost ?? 0) +
                              review.payload.quantity * (review.payload.acquisitionUnitCost ?? 0)) /
                            review.after
                          ).toFixed(2)}
                        </span>
                        <span className="mt-1 block text-muted-foreground text-xs">
                          {review.payload.supplierName || "Supplier not recorded"} · {review.payload.purchasedOn}{" "}
                          {review.payload.reference ? `· ${review.payload.reference}` : ""}
                        </span>
                      </p>
                    ) : null}
                    <p className="text-muted-foreground text-sm">
                      {actions[review.payload.kind].title} · {review.payload.quantity.toLocaleString()} {unitWord}
                      {review.payload.kind === "Count" ? " available after counting" : ""}
                    </p>
                    <div className="grid gap-3 rounded-xl border bg-muted/30 p-4">
                      <h4 className="font-medium text-sm">{review.location}</h4>
                      <p className="text-muted-foreground text-xs">Available stock · before → after</p>
                      <p className="flex items-center gap-3 text-2xl tabular-nums">
                        <span className="text-muted-foreground">{review.before}</span>
                        <ArrowRight className="size-5" aria-label="changes to" />
                        <strong>{review.after}</strong>
                      </p>
                      {review.payload.kind === "Count" ? (
                        <p className="text-muted-foreground text-xs">
                          {review.change === 0
                            ? "This matches the current count. Saving records that you checked it."
                            : `The final available total will be ${review.after}. This ${review.change > 0 ? "adds" : "removes"} ${Math.abs(review.change)} ${Math.abs(review.change) === 1 ? "unit" : "units"} to match your count.`}
                        </p>
                      ) : null}
                    </div>
                    {review.destination ? (
                      <>
                        <div className="grid gap-3 rounded-xl border bg-muted/30 p-4">
                          <h4 className="font-medium text-sm">{review.destination.location}</h4>
                          <p className="text-muted-foreground text-xs">Available stock · before → after</p>
                          <p className="flex items-center gap-3 text-2xl tabular-nums">
                            <span className="text-muted-foreground">{review.destination.stock}</span>
                            <ArrowRight className="size-5" aria-label="changes to" />
                            <strong>{review.destination.stock + review.payload.quantity}</strong>
                          </p>
                        </div>
                        {review.destination.createsItem ? (
                          <p className="rounded-lg border border-dashed p-3 text-sm">
                            This move creates an inventory record at {review.destination.location} with the same product
                            details and a unique SKU.
                          </p>
                        ) : null}
                        <p className="text-muted-foreground text-sm">Your total stock stays the same.</p>
                      </>
                    ) : null}
                    <div className="grid gap-1">
                      <h4 className="font-medium text-sm">Reference or reason</h4>
                      <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
                        {review.payload.notes}
                      </p>
                    </div>
                    <p className="text-muted-foreground text-xs">
                      Balances are rechecked when saving. This adjustment is recorded in stock history.
                    </p>
                    {staleReview ? (
                      <p role="alert" className="text-destructive text-sm">
                        Stock changed while you were reviewing.{" "}
                        {error
                          ? "Retrying checks whether this same adjustment was already recorded. Otherwise, go back to Details and review the updated balances."
                          : "Go back to Details and review the updated balances."}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </fieldset>
            </div>
            {error ? (
              <p role="alert" className="shrink-0 border-t px-5 py-3 text-destructive text-sm">
                {error}
              </p>
            ) : null}
            <div className="grid shrink-0 grid-cols-2 items-center gap-2 border-t bg-background px-5 py-4 sm:flex sm:px-6">
              <Button
                type="button"
                variant="outline"
                className="sm:mr-auto"
                disabled={busy}
                onClick={() => {
                  if (!saving.current) {
                    lookupVersion.current++;
                    setOpen(false);
                  }
                }}
              >
                Cancel
              </Button>
              {step > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setStep(step - 1);
                    setReview(null);
                    setError("");
                  }}
                >
                  Back
                </Button>
              ) : null}
              <Button
                type="submit"
                className={cn("h-auto min-h-9 whitespace-normal text-center", step > 0 && "col-span-2")}
                disabled={
                  busy ||
                  (step === 0 ? !item?.updatedAt : step === 1 ? !detailsValid : !review || (staleReview && !error))
                }
              >
                {busy
                  ? "Saving…"
                  : step === 0
                    ? "Continue"
                    : step === 1
                      ? kind === "Receive"
                        ? "Review receipt"
                        : "Review adjustment"
                      : confirmation}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
