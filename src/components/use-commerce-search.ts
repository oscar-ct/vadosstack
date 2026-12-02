"use client";

import * as React from "react";

import { useSearchParams } from "next/navigation";

import { useWorkspaceRouter } from "@/components/workspace-path-provider";

export function useCommerceSearch(path: string, query: string) {
  const router = useWorkspaceRouter();
  const searchParams = useSearchParams();
  const [value, setValue] = React.useState(query);
  const [isPending, startTransition] = React.useTransition();
  const draft = React.useRef(query);
  const requestedQuery = React.useRef<string | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const paramsRef = React.useRef(searchParams);
  paramsRef.current = searchParams;

  React.useEffect(() => {
    if (timer.current) return;
    if (requestedQuery.current !== null) {
      if (query !== requestedQuery.current) return;
      requestedQuery.current = null;
      if (draft.current.trim().slice(0, 200) === query) return;
    }
    draft.current = query;
    setValue(query);
  }, [query]);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function update(next: string) {
    draft.current = next;
    setValue(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const params = new URLSearchParams(paramsRef.current.toString());
      const trimmed = next.trim().slice(0, 200);
      if (trimmed) params.set("q", trimmed);
      else params.delete("q");
      params.delete("page");
      timer.current = null;
      if (trimmed === (paramsRef.current.get("q") ?? "") && !paramsRef.current.has("page")) {
        requestedQuery.current = null;
        return;
      }
      requestedQuery.current = trimmed;
      startTransition(() => {
        router.replace(`${path}${params.size ? `?${params}` : ""}`, { scroll: false });
      });
    }, 350);
  }

  function reset(next = "") {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    requestedQuery.current = null;
    draft.current = next;
    setValue(next);
  }

  return [value, update, reset, isPending] as const;
}
