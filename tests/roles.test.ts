import { expect, test } from "bun:test";
import { invoke } from "../src/api/handlers";
import type { AtlassianClient, JiraUser } from "../src/atlassian/client";
import { NotConnectedAtlassianClient } from "../src/atlassian/client";
import { MemorySecretStore } from "../src/services/settings";
import { MemoryRepository } from "../src/storage/memory";
import { makeCtx } from "./ctx";

const deps = { secrets: new MemorySecretStore() };
const names: JiraUser[] = [{ accountId: "acc-ann", displayName: "Ann Example" }];
class PeopleClient extends NotConnectedAtlassianClient {
  override async searchUsers() {
    return { status: "ok" as const, data: names, source: "jira" };
  }
  override async getUsers(ids: string[]) {
    return { status: "ok" as const, data: names.filter((n) => ids.includes(n.accountId)), source: "jira" };
  }
}

test("a fresh workspace gives everyone viewer; Jira admins are admins and cannot be demoted", async () => {
  const repo = new MemoryRepository();
  const atlassian: AtlassianClient = new PeopleClient();
  const someone = makeCtx({ repo, accountId: "acc-someone" });
  expect(await invoke("rerunReconciliation", {}, someone, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect((await invoke("commandCenter", {}, someone, deps)).ok).toBe(true);

  const admin = makeCtx({ repo, atlassian, accountId: "acc-admin", isSiteAdmin: true });
  expect((await invoke("searchPeople", { query: "ann" }, admin, deps)).ok).toBe(true);
  const granted = await invoke("setPersonRole", { accountId: "acc-ann", role: "analyst" }, admin, deps);
  expect(granted).toMatchObject({ ok: true, data: { grants: [{ accountId: "acc-ann", role: "analyst", displayName: "Ann Example" }] } });
  const ann = makeCtx({ repo, accountId: "acc-ann" });
  expect((await invoke("rerunReconciliation", {}, ann, deps)).ok).toBe(true);

  // An explicit grant never demotes a Jira administrator.
  await invoke("setPersonRole", { accountId: "acc-admin2", role: "viewer" }, admin, deps);
  expect((await invoke("listPeople", {}, makeCtx({ repo, accountId: "acc-admin2", isSiteAdmin: true }), deps)).ok).toBe(true);

  expect(await invoke("setPersonRole", { accountId: "acc-admin", role: "viewer" }, admin, deps)).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await invoke("setPersonRole", { accountId: "bad id!", role: "analyst" }, admin, deps)).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await invoke("updateSettings", { defaultRole: "admin" }, admin, deps)).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await invoke("setPersonRole", { accountId: "acc-x", role: "admin" }, ann, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await invoke("listPeople", {}, ann, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });

  await invoke("setPersonRole", { accountId: "acc-ann", role: null }, admin, deps);
  expect(await invoke("rerunReconciliation", {}, ann, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  const log = await repo.listAudit("ws-test", 100);
  expect(log.find((a) => a.action === "role.granted" && a.targetId === "acc-ann")?.detail).toMatchObject({ before: null, after: "analyst" });
  expect(log.find((a) => a.action === "role.revoked")?.detail).toMatchObject({ before: "analyst", after: null });
});
