// What the history shows, as the address of the page says it. So it can be kept, and the back button works.

import type { HistoryQuestion } from "../service/page-protocol.ts";

export type Order = "ran" | "waited" | "time" | "processors" | "memory" | "runs" | "failed" | "off" | "name";
const orders: readonly string[] = ["ran", "waited", "time", "processors", "memory", "runs", "failed", "off", "name"] satisfies Order[];

export interface Place extends HistoryQuestion {
  order: Order;
  /** The least first. */
  isUp: boolean;
}

export const usualDays = 30;
export const usualPlace: Place = { days: usualDays, project: null, requester: null, sort: null, order: "ran", isUp: false };

/** What makes no sense counts as not said. */
export function readPlace(search: string): Place {
  const given = new URLSearchParams(search);
  const text = (name: string) => given.get(name) || null;
  const days = Number(text("days") ?? usualDays);
  const [name, of] = [text("sort"), text("of")];
  const order = text("order") ?? "";
  return {
    days: text("days") === "all" ? null : Number.isSafeInteger(days) && days > 0 && days <= 36_500 ? days : usualDays,
    project: text("project"),
    requester: text("by"),
    sort: name !== null && of !== null ? { project: of, name } : null,
    order: orders.includes(order) ? (order as Order) : usualPlace.order,
    isUp: given.has("up"),
  };
}

/** Always an address of this page, whatever the names in it hold. */
export function addressOf({ days, project, requester, sort, order, isUp }: Place): string {
  const words = new URLSearchParams();
  if (days !== usualDays) words.set("days", days === null ? "all" : String(days));
  if (project) words.set("project", project);
  if (requester) words.set("by", requester);
  if (sort) {
    words.set("sort", sort.name);
    words.set("of", sort.project);
  }
  if (order !== usualPlace.order) words.set("order", order);
  if (isUp) words.set("up", "");
  const text = words.toString();
  return text ? `/history?${text}` : "/history";
}
