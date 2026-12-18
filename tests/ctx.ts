import { type AtlassianClient, NotConnectedAtlassianClient } from "../src/atlassian/client";
import type { ServiceContext } from "../src/services/context";
import { MemoryRepository } from "../src/storage/memory";
import type { Repository } from "../src/storage/repository";

export function makeCtx(over: Partial<ServiceContext> & { repo?: Repository; atlassian?: AtlassianClient } = {}): ServiceContext {
  let tick = 0;
  return {
    workspaceId: "ws-test",
    accountId: "acct-analyst",
    repo: new MemoryRepository(),
    atlassian: new NotConnectedAtlassianClient(),
    now: () => new Date(Date.UTC(2026, 11, 17, 16, 30, 0) + tick++ * 1000).toISOString(),
    isSiteAdmin: false,
    ...over,
  };
}
