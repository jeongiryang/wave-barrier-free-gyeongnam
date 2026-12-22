import type { Env } from "../shared/env";
import { budgetClock, SERVER_BUDGET_MS } from "../../lib/request-budget.js";
import { clean } from "../shared/http";
import {
  attemptProvider as attempt,
  fetchPublicTransportData as fetchPublicTransport,
  koreaYmd,
  publicTransportKey,
  type ProviderAttempt,
} from "../shared/provider-data";

export type PublicTransportSnapshot = {
  korailKey: boolean;
  tagoKey: boolean;
  korailPlans: ProviderAttempt | null;
  nearbyStops: ProviderAttempt | null;
  trainCatalog: ProviderAttempt | null;
  expressCatalog: ProviderAttempt | null;
  intercityCatalog: ProviderAttempt | null;
  arrivals: ProviderAttempt | null;
  arrivalRetrievedAt?: string | null;
};

/** A failed prerequisite is different from a successful empty stop search. */
export function arrivalDependencyFailure(nearbyStops: ProviderAttempt | null): ProviderAttempt | null {
  if (nearbyStops && !nearbyStops.ok) {
    return { ok: false, error: "주변 정류장을 확인하지 못해 버스 도착 정보를 조회하지 못했습니다." };
  }
  if (nearbyStops?.ok && nearbyStops.value.items.length) {
    const stop = nearbyStops.value.items[0];
    if (!clean(stop.citycode || stop.cityCode) || !clean(stop.nodeid || stop.nodeId)) {
      return { ok: false, error: "정류장 식별정보가 부족해 도착 정보를 조회하지 않았습니다." };
    }
  }
  return null;
}

// Only bus arrivals depend on the stop lookup. Both must finish within the
// same route deadline, even when a terminal catalogue is slow or unavailable.
async function fetchNearbyBus(env: Env, endLat: number, endLng: number) {
  const remaining = budgetClock(SERVER_BUDGET_MS.route);
  const deadline = AbortSignal.timeout(SERVER_BUDGET_MS.route);
  // A transient TAGO code 99 can arrive in a successful HTTP response. Allow
  // one additional GET across the whole chain, never a repeat of other APIs.
  let retried = false;
  async function requestBus(service: string, operation: string, params: Record<string, string>) {
    const query = () => attempt(fetchPublicTransport(env, "tago", service, operation, params, deadline));
    const first = await query();
    if (first.ok || retried || first.failure?.kind !== "upstream_error"
        || first.failure.code !== "99" || first.failure.httpStatus !== 200
        || first.failure.retryAfterMs !== null || remaining() < 2500) return first;
    retried = true;
    // Leave a brief recovery window when TAGO returns an immediate error.
    // Keep at least two seconds for the retry within the original deadline.
    await new Promise(resolve => setTimeout(resolve, Math.min(1000, remaining() - 2000)));
    if (deadline.aborted || remaining() <= 0) return first;
    return query();
  }
  const nearbyStops = await requestBus("https://apis.data.go.kr/1613000/BusSttnInfoInqireService", "getCrdntPrxmtSttnList", {
    gpsLati: String(endLat), gpsLong: String(endLng), numOfRows: "8",
  });
  let arrivals: ProviderAttempt | null = arrivalDependencyFailure(nearbyStops);
  let arrivalRetrievedAt: string | null = null;
  if (nearbyStops?.ok && nearbyStops.value.items.length) {
    const stop = nearbyStops.value.items[0];
    const cityCode = clean(stop.citycode || stop.cityCode);
    const nodeId = clean(stop.nodeid || stop.nodeId);
    if (cityCode && nodeId) {
      arrivals = await requestBus("https://apis.data.go.kr/1613000/ArvlInfoInqireService", "getSttnAcctoArvlPrearngeInfoList", { cityCode, nodeId, numOfRows: "8" });
      if (arrivals.ok) arrivalRetrievedAt = new Date().toISOString();
    }
  }
  return { nearbyStops, arrivals, arrivalRetrievedAt };
}

export async function fetchPublicTransportSnapshot(env: Env, endLat: number, endLng: number): Promise<PublicTransportSnapshot> {
  const korailKey = Boolean(publicTransportKey(env, "korail"));
  const tagoKey = Boolean(publicTransportKey(env, "tago"));
  const runYmd = koreaYmd();
  const [korailPlans, bus, trainCatalog, expressCatalog, intercityCatalog] = await Promise.all([
    korailKey ? attempt(fetchPublicTransport(env, "korail", "https://apis.data.go.kr/B551457/run/v2", "travelerTrainRunPlan2", {
      returnType: "JSON", numOfRows: "10", "cond[run_ymd::GTE]": runYmd, "cond[run_ymd::LTE]": runYmd,
    })) : null,
    tagoKey ? fetchNearbyBus(env, endLat, endLng) : { nearbyStops: null, arrivals: null, arrivalRetrievedAt: null },
    tagoKey ? attempt(fetchPublicTransport(env, "tago", "https://apis.data.go.kr/1613000/TrainInfo", "GetCtyCodeList")) : null,
    tagoKey ? attempt(fetchPublicTransport(env, "tago", "https://apis.data.go.kr/1613000/ExpBusInfo", "GetExpBusTrminlList", { numOfRows: "100" })) : null,
    tagoKey ? attempt(fetchPublicTransport(env, "tago", "https://apis.data.go.kr/1613000/SuburbsBusInfo", "GetSuberbsBusTrminlList", { numOfRows: "100" })) : null,
  ]);
  return { korailKey, tagoKey, korailPlans, ...bus, trainCatalog, expressCatalog, intercityCatalog };
}
