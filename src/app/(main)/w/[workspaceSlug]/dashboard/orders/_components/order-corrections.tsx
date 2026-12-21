"use client";

import { useState } from "react";

import { MoreHorizontal, Undo2, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspaceRouter } from "@/components/workspace-path-provider";
import { formatCurrency } from "@/lib/utils";

import { applyOrderCorrectionAction, previewOrderCorrectionAction } from "../correction-actions";

type Preview = Extract<Awaited<ReturnType<typeof previewOrderCorrectionAction>>, { success: true }>["preview"];
export function OrderCorrections({
  orderId,
  version,
  status,
  resolutions,
}: {
  orderId: string;
  version: number;
  status: string;
  resolutions: Array<{ id: string; label: string }>;
}) {
  const router = useWorkspaceRouter();
  const [kind, setKind] = useState<"void" | "undo" | null>(null);
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  function open(next: "void" | "undo") {
    setKind(next);
    setTargetId("");
    setReason("");
    setPreview(null);
    setConfirmed(false);
  }
  async function review() {
    if (!kind) return;
    setBusy(true);
    try {
      const result = await previewOrderCorrectionAction({
        orderId,
        expectedVersion: version,
        kind,
        ...(kind === "undo" ? { targetId } : {}),
      });
      if (!result.success) toast.error(result.message);
      else setPreview(result.preview);
    } catch {
      toast.error("Could not load the review. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!kind || !preview || !confirmed) return;
    setBusy(true);
    try {
      const result = await applyOrderCorrectionAction({
        orderId,
        expectedVersion: version,
        kind,
        ...(kind === "undo" ? { targetId } : {}),
        reason,
        confirmed: true,
      });
      if (!result.success) toast.error(result.message);
      else {
        toast.success(
          kind === "void"
            ? "Order voided. Reporting and inventory updated."
            : "Resolution undone. Recorded refunds were preserved.",
        );
        setKind(null);
        router.refresh();
      }
    } catch {
      toast.error("Could not save the correction. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }
  if (status === "Voided") return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            <MoreHorizontal className="size-4" /> More
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={!resolutions.length} onSelect={() => open("undo")}>
            <Undo2 className="size-4" /> Undo resolution
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open("void")}>
            <XCircle className="size-4" /> Void mistaken order
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={kind !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setKind(null);
        }}
      >
        <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b p-5 pr-10">
            <DialogTitle>{kind === "void" ? "Void mistaken order" : "Undo resolution"}</DialogTitle>
            <DialogDescription>
              {kind === "void"
                ? "For duplicate, test, or accidentally recorded orders. Real sales should use cancellations or returns."
                : "Correct a resolution recorded by mistake. The original and its reversal remain in history."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
            {!preview ? (
              <>
                {kind === "undo" ? (
                  <label className="grid gap-2 text-sm">
                    Resolution
                    <select
                      className="h-10 w-full rounded-md border bg-background px-3"
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                    >
                      <option value="">Choose a resolution</option>
                      {resolutions.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label htmlFor="order-correction-reason" className="grid gap-2 text-sm">
                  Reason
                  <Textarea
                    id="order-correction-reason"
                    value={reason}
                    maxLength={500}
                    placeholder="Explain what was recorded incorrectly"
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                <p className="text-sm">
                  <span className="font-medium">{preview.target}</span> · {reason}
                </p>
                {preview.blocked ? (
                  <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900 text-sm">
                    {preview.blocked}
                  </p>
                ) : null}
                <div className="rounded-md border p-3 text-sm">
                  <p className="mb-2 font-medium">Inventory changes</p>
                  {preview.stock.length ? (
                    <ul className="grid gap-3">
                      {preview.stock.map((s) => (
                        <li key={s.id}>
                          <p>{s.product}</p>
                          <p className="text-muted-foreground text-xs">
                            {s.location} · {s.before} → {s.after} available ({s.change > 0 ? "+" : ""}
                            {s.change})
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">No available stock changes.</p>
                  )}
                </div>
                <p className="text-sm">
                  Balance after correction: <strong>{formatCurrency(preview.balanceAfter)}</strong>
                </p>
                {preview.refundKept > 0 ? (
                  <p className="text-sm">
                    Recorded refunds of {formatCurrency(preview.refundKept)} remain in payment history.
                  </p>
                ) : null}
                <p className="rounded-md bg-muted p-3 text-sm">
                  {kind === "void"
                    ? "This order will be excluded from sales, tax, and order reporting. Its original payment history is preserved. This does not issue a refund or move money."
                    : "This restores the order’s quantities and credit before this resolution. Any completed refund remains recorded and may leave a balance owed. No money is moved."}
                </p>
                {!preview.blocked ? (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    I reviewed the stock and financial changes and confirm this corrects a mistake.
                  </label>
                ) : null}
              </>
            )}
          </div>
          <div className="flex justify-between gap-2 border-t p-4">
            <Button variant="outline" disabled={busy} onClick={() => (preview ? setPreview(null) : setKind(null))}>
              {preview ? "Back" : "Close"}
            </Button>
            {preview ? (
              <Button variant="destructive" disabled={busy || !confirmed || Boolean(preview.blocked)} onClick={save}>
                {busy ? "Saving…" : kind === "void" ? "Void order" : "Undo resolution"}
              </Button>
            ) : (
              <Button disabled={busy || reason.trim().length < 3 || (kind === "undo" && !targetId)} onClick={review}>
                {busy ? "Reviewing…" : "Review changes"}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
