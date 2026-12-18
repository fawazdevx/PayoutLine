import { type AtlassianClient, NotConnectedAtlassianClient } from "../src/atlassian/client";
import { DEFAULT_RECON_CONFIG } from "../src/domain/types";
import type { ServiceContext } from "../src/services/context";
import { MemoryRepository } from "../src/storage/memory";
import type { Repository } from "../src/storage/repository";

export function makeCtx(over: Partial<ServiceContext> & { repo?: Repository; atlassian?: AtlassianClient } = {}): ServiceContext {
  let tick = 0;
  const repo = new MemoryRepository();
  // The default role is viewer; the test account is granted analyst, as an admin would.
  void repo.saveSettings("ws-test", { recon: DEFAULT_RECON_CONFIG, roles: { "acct-analyst": "analyst" }, defaultRole: "viewer", retentionDays: 395, maskCustomerData: true });
  return {
    workspaceId: "ws-test",
    accountId: "acct-analyst",
    repo,
    atlassian: new NotConnectedAtlassianClient(),
    now: () => new Date(Date.UTC(2026, 11, 17, 16, 30, 0) + tick++ * 1000).toISOString(),
    isSiteAdmin: false,
    ...over,
  };
}
