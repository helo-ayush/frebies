"use client";

import { useEffect, useState } from "react";
import { sitePaymentsMode } from "@/components/billing/rules";
import { ledgerBrowser, type LedgerCatalog, type PaymentsMode } from "@/lib/billing/ledger-browser";
import { CREDITS_LIVE } from "@/lib/site/business";

/** The public catalog is the same for everyone and cached by the ledger for 5 minutes; read it once a visit. */
const CACHE_MS = 5 * 60_000;
let cached: { at: number; promise: Promise<LedgerCatalog | null> } | null = null;

function loadCatalog(): Promise<LedgerCatalog | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.promise;
  // A failed read counts as "payments off"; it is tried again on the next page that asks.
  const promise = ledgerBrowser.catalog().catch(() => {
    if (cached?.promise === promise) cached = null;
    return null;
  });
  cached = { at: Date.now(), promise };
  return promise;
}

export type CatalogState = {
  /** "off": credits are off in this build, so the ledger is not asked. */
  status: "off" | "loading" | "ready" | "failed";
  catalog: LedgerCatalog | null;
  /** "off" until the catalog says otherwise, when it can't be read, and for "live" while PAYMENTS_LIVE is off. */
  paymentsMode: PaymentsMode;
};

const OFF: CatalogState = { status: "off", catalog: null, paymentsMode: "off" };

/** GET /v1/catalog for the pages that sell credits (/pricing, /account). Public: no sign-in needed. */
export function useCatalog(): CatalogState {
  const [state, setState] = useState<CatalogState>(
    CREDITS_LIVE ? { status: "loading", catalog: null, paymentsMode: "off" } : OFF,
  );
  useEffect(() => {
    if (!CREDITS_LIVE) return;
    let live = true;
    void loadCatalog().then((catalog) => {
      if (!live) return;
      setState(
        catalog
          ? { status: "ready", catalog, paymentsMode: sitePaymentsMode(catalog.paymentsMode) }
          : { status: "failed", catalog: null, paymentsMode: "off" },
      );
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}
