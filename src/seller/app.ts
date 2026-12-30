import type { AppOptions } from "../app/shell.ts";
import type { CommonCalls, SellerCalls } from "../shared.ts";
import { SellerService } from "./service.ts";

export const sellerApp: AppOptions<SellerService> = {
  name: "Sealed Tender Seller",
  backupName: "sealed-tender-seller-backup",
  create: (deps) => new SellerService(deps),
  calls: (service) =>
    ({
      search: (query) => service.search(query),
      submit: (tender) => service.submit(tender),
    }) satisfies Omit<SellerCalls, keyof CommonCalls>,
};
