"use client";

import { useState } from "react";

import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Purchase = {
  id: number;
  quantity: string;
  unitCost: string;
  supplier: string;
  purchasedOn: string;
  reference: string;
};
export function InitialPurchases({ today }: { today: string }) {
  const empty = (id: number): Purchase => ({
    id,
    quantity: "",
    unitCost: "",
    supplier: "",
    purchasedOn: today,
    reference: "",
  });
  const [purchases, setPurchases] = useState<Purchase[]>([empty(0)]);
  const [nextId, setNextId] = useState(1);
  const update = (id: number, field: keyof Omit<Purchase, "id">, value: string) =>
    setPurchases((rows) => rows.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
  const entries = purchases
    .filter((row) => row.quantity || row.unitCost || row.supplier || row.reference)
    .map((row) => ({
      quantity: Number(row.quantity),
      unitCost: Number(row.unitCost),
      supplier: row.supplier,
      purchasedOn: row.purchasedOn,
      reference: row.reference,
    }));
  const units = entries.reduce((sum, row) => sum + row.quantity, 0);
  const total = entries.reduce((sum, row) => sum + row.quantity * Math.round(row.unitCost * 100), 0) / 100;
  const money = (value: number) =>
    Number.isFinite(value) ? value.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "—";
  return (
    <div className="grid gap-3">
      <input type="hidden" name="initialPurchases" value={JSON.stringify(entries)} />
      {purchases.map((row, index) => (
        <div key={row.id} className="grid gap-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium text-sm">Purchase {index + 1}</p>
            {purchases.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove purchase ${index + 1}`}
                onClick={() => setPurchases((rows) => rows.filter((entry) => entry.id !== row.id))}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ["quantity", "Quantity", "number"],
                ["unitCost", "Unit cost ($)", "number"],
                ["supplier", "Supplier", "text"],
                ["purchasedOn", "Purchase date", "date"],
              ] as const
            ).map(([field, label, type]) => (
              <div key={field} className="grid min-w-0 gap-2">
                <Label htmlFor={`purchase-${row.id}-${field}`}>{label}</Label>
                <Input
                  id={`purchase-${row.id}-${field}`}
                  type={type}
                  required={
                    (field === "quantity" || field === "unitCost") &&
                    Boolean(row.quantity || row.unitCost || row.supplier || row.reference)
                  }
                  value={row[field]}
                  onChange={(event) => update(row.id, field, event.target.value)}
                  min={field === "quantity" ? 1 : field === "unitCost" ? 0 : undefined}
                  max={type === "number" ? 1_000_000 : undefined}
                  step={field === "quantity" ? 1 : field === "unitCost" ? "0.01" : undefined}
                  maxLength={type === "text" ? 200 : undefined}
                  placeholder={field === "quantity" ? "0" : field === "unitCost" ? "0.00" : undefined}
                />
              </div>
            ))}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`purchase-${row.id}-reference`}>Receipt / reference (optional)</Label>
            <Input
              id={`purchase-${row.id}-reference`}
              value={row.reference}
              maxLength={200}
              onChange={(event) => update(row.id, "reference", event.target.value)}
            />
          </div>
          <p className="text-right text-muted-foreground text-xs">
            Purchase total{" "}
            <span className="ml-2 text-foreground tabular-nums">
              {money(Number(row.quantity) * Number(row.unitCost))}
            </span>
          </p>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        onClick={() => {
          setPurchases((rows) => [...rows, empty(nextId)]);
          setNextId((id) => id + 1);
        }}
      >
        <Plus className="size-4" />
        Add another purchase
      </Button>
      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3 text-xs">
        <div>
          <dt className="text-muted-foreground">Total units</dt>
          <dd className="mt-1 font-medium text-sm tabular-nums">
            {Number.isFinite(units) ? units.toLocaleString() : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Total investment</dt>
          <dd className="mt-1 font-medium text-sm tabular-nums">{money(total)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Average unit cost</dt>
          <dd className="mt-1 font-medium text-sm tabular-nums">{money(units ? total / units : 0)}</dd>
        </div>
      </dl>
      <p className="text-muted-foreground text-xs">
        Include purchase tax and allocated delivery costs in unit cost. Leave purchases blank to create the item without
        stock.
      </p>
    </div>
  );
}
