import { useScreenLoadEffect } from "@/data/useScreenLoadEffect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { calculateResources, DEFAULT_CALCULATOR_DRAFT, normalizeCalculatorDraft, normalizeCalculatorPool, normalizePackQuantities, normalizePendingCalculatorTarget, recommendPacks, selectedPackQuantities, summarizeSelectedPacks } from "@/domain/calculator";
import { normalizeCurrency, todayKey } from "@/domain/format";
import type { CalculatorDraft, Currency, PendingExpense, Pool, ReserveUnit } from "@/domain/types";
import { storage } from "@/data/repositories/storage";
import { STORAGE_KEYS } from "@/data/repositories/storage.types";
import { DIA_PER_PULL, getPackTiers } from "@/data/packs";

export function useCalculatorModel() {
  const [draft, setDraft] = useState<CalculatorDraft>(DEFAULT_CALCULATOR_DRAFT);
  const [ready, setReady] = useState(false);
  const [persistenceEnabled, setPersistenceEnabled] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [targetHandoff, setTargetHandoff] = useState<string | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveRevision = useRef(0);

  useScreenLoadEffect(useCallback(() => {
    let active = true;
    void Promise.all([
      storage.get<unknown>(STORAGE_KEYS.calculator, DEFAULT_CALCULATOR_DRAFT),
      storage.get<unknown>(STORAGE_KEYS.pendingCalculatorTarget, null),
      storage.get<unknown>("packQuantities", null),
      storage.get<unknown>("packCurrency", "TWD"),
    ])
      .then(async ([stored, pendingValue, legacyQuantities, savedCurrency]) => {
        if (!active) return;
        const normalized = normalizeCalculatorDraft(stored);
        normalized.currency ??= normalizeCurrency(savedCurrency);
        if (normalized.packQuantities === undefined && legacyQuantities !== null) normalized.packQuantities = normalizePackQuantities(legacyQuantities);
        const pending = normalizePendingCalculatorTarget(pendingValue);
        setDraft(pending ? {
          ...normalized,
          pool: pending.pool ?? normalized.pool,
          pulls: pending.pulls,
        } : normalized);
        setTargetHandoff(pending?.source ?? null);
        setPersistenceEnabled(true);
        setStorageError(null);
        if (pendingValue !== null) await storage.remove(STORAGE_KEYS.pendingCalculatorTarget);
      })
      .catch(() => {
        if (active) {
          setPersistenceEnabled(false);
          setStorageError("無法讀取先前的換算資料；為避免覆蓋原資料，目前輸入仍可試算，但這次不會自動儲存。");
        }
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []));

  useEffect(() => {
    if (!ready || !persistenceEnabled) return;
    let active = true;
    const revision = ++saveRevision.current;
    const write = saveQueue.current
      .catch(() => undefined)
      .then(() => storage.set(STORAGE_KEYS.calculator, draft));
    saveQueue.current = write;
    void write
      .then(() => {
        if (active && revision === saveRevision.current) setStorageError(null);
      })
      .catch(() => {
        if (active && revision === saveRevision.current) {
          setStorageError("換算內容目前無法儲存到這台裝置；請確認裝置仍有可用儲存空間。");
        }
      });
    return () => { active = false; };
  }, [draft, persistenceEnabled, ready]);

  const resource = useMemo(() => calculateResources(draft), [draft]);
  const recommendation = useMemo(() => recommendPacks(draft), [draft]);
  const selectedPacks = useMemo(() => summarizeSelectedPacks(draft), [draft]);

  function setPackQuantity(index: number, value: number) {
    setDraft((current) => {
      const quantities = selectedPackQuantities(current);
      if (index < 0 || index >= quantities.length) return current;
      quantities[index] = value;
      return { ...current, packQuantities: normalizePackQuantities({ ...current.packQuantities, [current.pool]: quantities }) };
    });
  }

  function applyRecommendedPacks() {
    setDraft((current) => {
      const packQuantities = { ...current.packQuantities };
      delete packQuantities[current.pool];
      return { ...current, packQuantities };
    });
  }

  async function saveSelectedPacksAsExpense(): Promise<boolean> {
    if (!selectedPacks.count || !selectedPacks.cost) return false;
    try {
      await storage.set(STORAGE_KEYS.pendingExpense, {
        amt: selectedPacks.cost, currency: draft.currency ?? "TWD", cat: "抽卡禮包", date: todayKey(),
        note: `${selectedPacks.estimatedPrices ? "禮包推估 · " : ""}${draft.pool} · ${selectedPacks.items.join("、")}`,
      } satisfies PendingExpense);
      setStorageError(null);
      return true;
    } catch {
      setStorageError("選取的禮包無法帶入錢包，請確認裝置儲存空間後再試一次。");
      return false;
    }
  }

  const updateNumber = useCallback((key: "cur" | "tickets" | "pulls" | "reserve", value: number) => {
    const number = Number(value);
    const bounded = Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, number)) : 0;
    const safeValue = key === "reserve" ? bounded : Math.floor(bounded);
    setDraft((current) => ({ ...current, [key]: safeValue }));
  }, []);

  const setPool = useCallback((pool: Pool) => setDraft((current) => ({ ...current, pool: normalizeCalculatorPool(pool) })), []);

  const setReserveUnit = useCallback((unit: ReserveUnit) => {
    setDraft((current) => {
      if (current.reserveUnit === unit) return current;
      const reserve =
        unit === "dia"
          ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(current.reserve * DIA_PER_PULL))
          : Number((current.reserve / DIA_PER_PULL).toFixed(2));
      return { ...current, reserve, reserveUnit: unit };
    });
  }, []);

  const savePackPlanAsExpense = useCallback(async (
    pool: Pool,
    tier: string,
    planCost: number,
    context?: string,
  ): Promise<boolean> => {
    if (!Number.isFinite(planCost) || planCost <= 0 || !tier.trim()) return false;
    const pending: PendingExpense = {
      amt: planCost,
      currency: "TWD",
      cat: "抽卡禮包",
      note: `${getPackTiers(pool).some(tier => tier.priceStatus === "estimated") ? "禮包推估 · " : ""}${context?.trim() ? `${context.trim()} · ` : ""}${pool} · 買到第 ${tier.trim()} 階`,
      date: todayKey(),
    };
    try {
      await storage.set(STORAGE_KEYS.pendingExpense, pending);
      setStorageError(null);
      return true;
    } catch {
      setStorageError("禮包建議無法帶入錢包，因為裝置目前無法儲存暫存資料。請確認儲存空間後再試一次。");
      return false;
    }
  }, []);

  const saveRecommendationAsExpense = useCallback(async (): Promise<boolean> => {
    if (recommendation.status !== "recommended" || !recommendation.planCost || !recommendation.tier) return false;
    return savePackPlanAsExpense(draft.pool, recommendation.tier.tier, recommendation.planCost);
  }, [draft.pool, recommendation, savePackPlanAsExpense]);

  return {
    ready,
    tiers: getPackTiers(draft.pool, draft.currency),
    draft,
    resource,
    recommendation,
    selectedPacks,
    setCurrency: (currency: Currency) => setDraft(current => ({ ...current, currency })),
    setOfficialTickets: (count: number) => setDraft(current => ({ ...current, officialTicketsByPool: { ...current.officialTicketsByPool, [current.pool]: Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0 } })),
    restoreOfficialTickets: () => setDraft(current => {
      const overrides = { ...current.officialTicketsByPool };
      delete overrides[current.pool];
      return { ...current, officialTicketsByPool: overrides };
    }),
    reset: async () => {
      try {
        await storage.remove("packQuantities");
        setDraft({ ...DEFAULT_CALCULATOR_DRAFT, currency: draft.currency });
        setStorageError(null);
      } catch { setStorageError("無法重設換算，請確認裝置儲存空間後再試一次。"); }
    },
    setPackQuantity,
    applyRecommendedPacks,
    saveSelectedPacksAsExpense,
    targetHandoff,
    storageError,
    updateNumber,
    setPool,
    setReserveUnit,
    savePackPlanAsExpense,
    saveRecommendationAsExpense,
    clearTargetHandoff: () => setTargetHandoff(null),
  };
}
