import { describe, expect, it } from "vitest";
import { getPackTiers } from "@/data/packs";
import { SCHEDULE } from "@/data/schedule";
import { DEFAULT_CALCULATOR_DRAFT, calculateResources, normalizeCalculatorDraft, officialTicketCount, recommendPacks, summarizeSelectedPacks } from "@/domain/calculator";
import { createLocalBackup, parseLocalBackup, validateLocalBackupData } from "@/domain/backup";
import { poolForScheduleEvent } from "@/domain/planner";
import { CURRENCIES } from "@/domain/types";

describe("daily pack evidence and provisional daily reruns", () => {
  it("confirms all seven daily foreign tiers and retains the TWD tier absent from the screenshot", () => {
    expect(getPackTiers("日卡池", "HKD").map(tier => tier.price)).toEqual([5, 8, 38, 78, 98, 218, 428]);
    expect(getPackTiers("日卡池", "MYR").map(tier => tier.price)).toEqual([1.9, 4.9, 22.9, 49.9, 59.9, 124.9, 249.9]);
    for (const currency of CURRENCIES) expect(getPackTiers("日卡池", currency).every(tier => tier.priceStatus === "confirmed")).toBe(true);
    expect(getPackTiers("日卡池")[0]).toMatchObject({ price: 15, packPulls: 1, qty: 5, priceSource: "戀與深空_禮包總表" });
  });

  it("labels every provisional rerun currency as estimated and prices the full five-tier limit", () => {
    for (const [currency, cost] of [["TWD", 9870], ["HKD", 2588], ["MYR", 1496.4]] as const) {
      const tiers = getPackTiers("日卡復刻池", currency);
      expect(tiers).toHaveLength(5);
      expect(tiers.every(tier => tier.priceStatus === "estimated")).toBe(true);
      expect(tiers.at(-1)).toMatchObject({ cumPulls: 254, cumCost: cost });
      const selected = summarizeSelectedPacks({ ...DEFAULT_CALCULATOR_DRAFT, pool: "日卡復刻池", currency, packQuantities: { 日卡復刻池: [1, 1, 1, 3, 10] } });
      expect(selected).toMatchObject({ cost, pulls: 254, estimatedPrices: true, missingPrices: false });
    }
    expect(recommendPacks({ ...DEFAULT_CALCULATOR_DRAFT, pool: "日卡復刻池", pulls: 255 })).toMatchObject({ status: "overflow", planPulls: 254, planCost: 9870 });
  });

  it("does not deduct unconfirmed rewards and preserves independent settings through backup", () => {
    expect(officialTicketCount("日卡復刻池", 150)).toBe(0);
    const calculator = normalizeCalculatorDraft({ ...DEFAULT_CALCULATOR_DRAFT, pool: "日卡復刻池", pulls: 150, officialTicketsByPool: { 日卡復刻池: 7, 日卡池: 10 }, packQuantities: { 日卡復刻池: [1, 0, 0, 0, 0], 生日復刻池: [0, 1, 0, 0, 0] } });
    expect(calculateResources({ ...calculator, officialTicketsByPool: {} })).toMatchObject({ gapDia: 22500, officialTickets: 0 });
    expect(calculateResources(calculator)).toMatchObject({ officialTickets: 7, initialTickets: 0, milestoneTickets: 0, gapDia: 21450 });
    expect(summarizeSelectedPacks(calculator)).toMatchObject({ cost: 30, pulls: 2, count: 1 });
    const restored = parseLocalBackup(JSON.stringify(createLocalBackup(validateLocalBackupData({ calculator, budgets: {}, expenses: [] }))));
    expect(restored.calculator).toEqual(calculator);
  });

  it("routes named daily reruns from the schedule into their own planning pool", () => {
    const event = SCHEDULE.find(event => event.name === "夏以晝沈冥日卡2.0復刻")!;
    expect(poolForScheduleEvent(event)).toBe("日卡復刻池");
    expect(poolForScheduleEvent({ ...event, name: "黎深脈脈傾音復刻" })).toBe("生日復刻池");
  });
});
