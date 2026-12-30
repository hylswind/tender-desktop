import type { AppOptions } from "../app/shell.ts";
import type { BuyerCalls, CommonCalls } from "../shared.ts";
import { BuyerService } from "./service.ts";

export const buyerApp: AppOptions<BuyerService> = {
  name: "Sealed Tender Buyer",
  backupName: "sealed-tender-buyer-backup",
  create: (deps) => new BuyerService(deps),
  calls: (service) =>
    ({
      publish: (draft) => service.publish(draft),
      award: (requestId, tenderIds) => service.award(requestId, tenderIds),
    }) satisfies Omit<BuyerCalls, keyof CommonCalls>,
};
