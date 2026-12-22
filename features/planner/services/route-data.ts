import { CLIENT_BUDGET_MS } from "../../../lib/request-budget.js";
import type { RouteAlternative, RoutePoint } from "../../routing/types";
import type {
  DestinationCrowd,
  Place,
  TransportContext,
  TransportProvider,
} from "../types";
import { optionalPlannerJson, plannerJson } from "./api";
import type { RouteTravelMode } from "../hooks/useRouteView";

export interface RouteDataBundle {
  alternatives?: RouteAlternative[];
  providers?: TransportProvider[];
  context?: TransportContext;
  configured?: boolean;
  message?: string;
}

export async function fetchDestinationCrowd(
  region: string,
  place: Place,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    action: "crowd",
    region,
    title: place.name,
  });
  const data = await optionalPlannerJson<{ crowd?: DestinationCrowd | null }>(
    `/api/wave?${params.toString()}`,
    { signal, timeoutMs: CLIENT_BUDGET_MS.crowd },
  );
  return data?.crowd || null;
}

// The selected map leg and the automatic timetable scan can overlap.
// Join identical live reads in this tab only. Never retain a finished route.
type PendingRoute = {
  controller: AbortController;
  work: Promise<RouteDataBundle>;
  readers: number;
};
const pendingTransit = new Map<string, PendingRoute>();

function joinTransit(url: string, signal: AbortSignal): Promise<RouteDataBundle> {
  if (signal.aborted) return Promise.reject(signal.reason);
  let entry = pendingTransit.get(url);
  if (!entry) {
    const controller = new AbortController();
    const work = plannerJson<RouteDataBundle>(url, {
      cache: "no-store", signal: controller.signal, timeoutMs: CLIENT_BUDGET_MS.route,
    }).finally(() => {
      if (pendingTransit.get(url)?.controller === controller) pendingTransit.delete(url);
    });
    entry = { controller, work, readers: 0 };
    pendingTransit.set(url, entry);
  }
  const flight = entry;
  flight.readers++;
  return new Promise<RouteDataBundle>((resolve, reject) => {
    const abort = () => {
      reject(signal.reason);
      if (--flight.readers === 0) {
        if (pendingTransit.get(url) === flight) pendingTransit.delete(url);
        flight.controller.abort();
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    flight.work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function fetchRouteData(
  origin: RoutePoint,
  destination: { lat: number; lng: number },
  mode: RouteTravelMode,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    startLat: String(origin.lat),
    startLng: String(origin.lng),
    endLat: String(destination.lat),
    endLng: String(destination.lng),
    mode,
  });
  const url = `/api/route?${params.toString()}`;
  if (mode === "transit") return joinTransit(url, signal);
  return plannerJson<RouteDataBundle>(url, {
    cache: "no-store",
    signal,
    timeoutMs: CLIENT_BUDGET_MS.route,
  });
}
