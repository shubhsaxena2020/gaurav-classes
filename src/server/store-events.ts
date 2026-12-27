/** Connect emitLive here once the live lane lands. Called only after commit. */
export function emitStoreEvent(event: "order.placed" | "bill.paid", branchId: string, id: string) {
  void [event, branchId, id];
}
