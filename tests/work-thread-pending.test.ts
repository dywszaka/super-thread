import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { JsonStore } from "../src/main/persistence/json-store";
import { WorkspaceService, type WorkspaceGitRuntime } from "../src/main/application/workspace-service";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, type Session, type WorkThread } from "../src/shared/domain";
import { MAX_WORK_THREAD_PENDING_NOTE_LENGTH, pendingWorkThreadSchema } from "../src/shared/contract";
import { DAY_MS, settleWorkThreadTime, workThreadElapsedMs, workThreadAge } from "../src/shared/work-thread-age";
import { defaultAppSettings } from "../src/shared/app-settings";
import { todoThreadOptions } from "../src/shared/todos";
import { visibleWorkspaces } from "../src/renderer/src/features/workspace/selection";
import { WorkThreadSearch } from "../src/renderer/src/features/workspace/work-thread-search";
import { activityEntries } from "../src/renderer/src/features/workspace/activity-entries";

const iso = (time: number): string => new Date(time).toISOString();
const origin = Date.parse("2026-11-01T00:00:00Z");
const thread = (): WorkThread => ({ id: "thread", name: "Waiting for API", status: "active", pinned: true, sidebarOrder: 4, document: "Keep Doc", documentUpdatedAt: iso(origin), todos: [], createdAt: iso(origin), updatedAt: iso(origin), elapsedMs: 0, activeSince: iso(origin) });

async function fixture(t: TestContext, git?: WorkspaceGitRuntime) {
  const root = await mkdtemp(join(tmpdir(), "superthread-pending-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "state.json");
  const created: Session[] = [];
  const killed: string[] = [];
  const terminals = Object.assign(new EventEmitter(), {
    has: () => false, create: (session: Session) => { created.push(session); return 100 + created.length; },
    kill: (id: string) => killed.push(id), shutdown: () => {}, write: () => {}, resize: () => {}, attach: () => ({ data: "", sequence: 0 })
  }) as unknown as TerminalRuntime;
  const store = new JsonStore(path);
  const service = new WorkspaceService(store, terminals, git ? () => git : undefined);
  await service.initialize();
  t.after(() => service.shutdown());
  await store.update((draft) => {
    draft.workThreads.push(thread());
    draft.projects.push({ id: "project", name: "Project", code: "project", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: root, isGit: false, createdAt: "now" });
    draft.workspaces.push({ id: "workspace", workThreadId: "thread", name: "Workspace", kind: "main", projectId: "project", deviceId: "dev_local", checkoutId: "checkout", path: root, branch: "", baseBranch: "", status: "ready", createdAt: "now", updatedAt: "now" });
    draft.sessions.push({ id: "session", workspaceId: "workspace", name: "Terminal", status: "running", shell: "/bin/zsh", createdAt: "now" });
  });
  return { root, path, store, service, created, killed, terminals };
}

test("clock accumulates repeated Active intervals and excludes Pending and Finished, across restart and reopen", () => {
  const item = thread();
  settleWorkThreadTime(item, iso(origin + 2 * DAY_MS));
  item.status = "pending";
  assert.equal(workThreadElapsedMs(item, origin + 7 * DAY_MS), 2 * DAY_MS);
  assert.equal(workThreadAge(item, defaultAppSettings(), origin + 7 * DAY_MS), null);
  const restored: WorkThread = JSON.parse(JSON.stringify(item));
  restored.status = "active"; restored.activeSince = iso(origin + 7 * DAY_MS);
  assert.deepEqual(workThreadAge(restored, defaultAppSettings(), origin + 8 * DAY_MS), { days: 3, level: "reminder" });
  settleWorkThreadTime(restored, iso(origin + 8 * DAY_MS));
  restored.status = "pending";
  assert.equal(workThreadElapsedMs(restored, origin + 100 * DAY_MS), 3 * DAY_MS);
  restored.status = "active"; restored.activeSince = iso(origin + 100 * DAY_MS);
  settleWorkThreadTime(restored, iso(origin + 104 * DAY_MS));
  restored.status = "finished";
  assert.equal(workThreadElapsedMs(restored, origin + 200 * DAY_MS), 7 * DAY_MS);
  restored.status = "active"; restored.activeSince = iso(origin + 200 * DAY_MS);
  assert.equal(workThreadElapsedMs(restored, origin + 201 * DAY_MS), 8 * DAY_MS);
});

test("pending input validates optional notes, exact fields and bounded lengths", () => {
  assert.deepEqual(pendingWorkThreadSchema.parse({ id: "thread" }), { id: "thread", note: "" });
  assert.equal(pendingWorkThreadSchema.parse({ id: "thread", note: "  等待\n账号  " }).note, "  等待\n账号  ");
  for (const patch of [{ id: "" }, { note: null }, { note: 2 }, { note: "x".repeat(MAX_WORK_THREAD_PENDING_NOTE_LENGTH + 1) }, { status: "active" }]) {
    assert.equal(pendingWorkThreadSchema.safeParse({ id: "thread", ...patch }).success, false);
  }
});

test("pending keeps live resources, pin/order and Doc; duplicate actions do not reset clocks", async (t) => {
  const f = await fixture(t);
  const before = f.service.snapshot();
  await f.service.pendingWorkThread({ id: "thread", note: "Waiting for API" });
  const pending = f.service.snapshot();
  const item = pending.workThreads[0]!;
  assert.equal(item.status, "pending"); assert.equal(item.activeSince, undefined);
  assert.ok(item.elapsedMs! > DAY_MS);
  assert.equal(item.documentUpdatedAt, before.workThreads[0]!.documentUpdatedAt);
  assert.equal(item.pinned, true); assert.equal(item.sidebarOrder, 4);
  assert.deepEqual(pending.workspaces, before.workspaces); assert.deepEqual(pending.sessions, before.sessions);
  assert.equal(f.created.length + f.killed.length, 0);
  await f.service.pendingWorkThread({ id: "thread", note: "Must not overwrite" });
  assert.deepEqual(f.service.snapshot().workThreads[0], item);
  assert.deepEqual((await new JsonStore(f.path).load()).workThreads[0], item);
  await f.service.updateWorkThreadPendingNote({ id: "thread", note: "API ready soon" });
  assert.equal(f.service.snapshot().workThreads[0]!.elapsedMs, item.elapsedMs);
  await f.service.createTodo({ workThreadId: "thread", title: "Check response", date: "2026-12-11" });
  assert.equal(f.service.snapshot().workThreads[0]!.status, "pending");
  assert.equal(todoThreadOptions(f.service.snapshot().workThreads).length, 1);
  await assert.rejects(() => f.service.createSession({ workspaceId: "workspace" }), /Continue/);
  await assert.rejects(() => f.service.createBrowser({ workspaceId: "workspace" }), /Continue/);
  await assert.rejects(() => f.service.createWorkspace({ workThreadId: "thread", deviceId: "dev_local", projectId: "project", name: "New", kind: "main" }), /Continue/);
  assert.equal(f.created.length, 0);
  assert.equal(visibleWorkspaces(pending, { type: "all-workspaces" }).length, 0);
  assert.equal(visibleWorkspaces(pending, { type: "work-thread", id: "thread" }).length, 1);
  assert.equal(new WorkThreadSearch().search(pending.workThreads, "API").pending.length, 1);
  assert.match(activityEntries({ ...pending, terminalPrograms: [{ sessionId: "session", programs: ["python"] }] })[0]!.context, /Pending/);
  await f.service.continueWorkThread("thread");
  const active = f.service.snapshot().workThreads[0]!;
  assert.equal(active.status, "active"); assert.ok(active.lastPending?.endedAt);
  assert.equal(active.elapsedMs, item.elapsedMs);
  await f.service.continueWorkThread("thread");
  assert.deepEqual(f.service.snapshot().workThreads[0], active);
  assert.equal(f.created.length + f.killed.length, 0);
});

test("failed pending and continue writes keep their committed state and allow retry", async (t) => {
  const f = await fixture(t);
  const before = f.service.snapshot().workThreads[0]!;
  await mkdir(`${f.path}.tmp`);
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }));
  assert.deepEqual(f.service.snapshot().workThreads[0], before);
  await rm(`${f.path}.tmp`, { recursive: true });
  await f.service.pendingWorkThread({ id: "thread" });
  const pending = f.service.snapshot().workThreads[0]!;
  await mkdir(`${f.path}.tmp`);
  await assert.rejects(() => f.service.continueWorkThread("thread"));
  assert.deepEqual(f.service.snapshot().workThreads[0], pending);
  await rm(`${f.path}.tmp`, { recursive: true });
  await f.service.continueWorkThread("thread");
});

test("Pending can Finish directly; failure freezes time and success retains history through Reopen", async (t) => {
  const f = await fixture(t);
  await f.service.pendingWorkThread({ id: "thread", note: "Waiting" });
  const pending = f.service.snapshot().workThreads[0]!;
  await assert.rejects(() => f.service.finishWorkThread({ id: "thread", workspaceIds: [], forceWorkspaceIds: [] }), /Workspaces changed/);
  assert.deepEqual(f.service.snapshot().workThreads[0], pending);
  assert.equal((await f.service.inspectWorkThreadFinish("thread")).workspaces.length, 1);
  await f.service.finishWorkThread({ id: "thread", workspaceIds: ["workspace"], forceWorkspaceIds: [], outcome: "cancelled", note: "No longer needed" });
  const finished = f.service.snapshot().workThreads[0]!;
  assert.equal(finished.status, "finished"); assert.equal(finished.elapsedMs, pending.elapsedMs);
  assert.equal(finished.lastPending?.endedAt, finished.finishedAt);
  assert.equal(f.service.snapshot().workspaces.length, 0);
  await assert.rejects(() => f.service.continueWorkThread("thread"), /Reopen/);
  await f.service.reopenWorkThread("thread");
  const reopened = f.service.snapshot().workThreads[0]!;
  assert.equal(reopened.status, "active"); assert.equal(reopened.elapsedMs, finished.elapsedMs);
  assert.equal(reopened.finishedAt, undefined); assert.deepEqual(reopened.completion, finished.completion);
  assert.equal(reopened.lastPending?.note, "Waiting"); assert.equal(f.service.snapshot().workspaces.length, 0);
});

test("pending cannot race independent workspace initialization", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const git = { createWorktree: async () => { entered(); await held; throw new Error("test creation failure"); } } as unknown as WorkspaceGitRuntime;
  const f = await fixture(t, git);
  await f.store.update((draft) => { draft.checkouts[0]!.isGit = true; });
  const creation = f.service.createWorkspace({ workThreadId: "thread", deviceId: "dev_local", projectId: "project", kind: "worktree", name: "Isolated", baseBranch: "main" });
  await started;
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }), /initialization/);
  release(); await assert.rejects(creation, /test creation failure/);
  await f.service.pendingWorkThread({ id: "thread" });
});

test("schema 20 retires only old Archived metadata before runtime restoration and preserves all disk contents", async (t) => {
  const f = await fixture(t);
  f.service.shutdown();
  const archivedPath = join(f.root, "old-worktree");
  await mkdir(archivedPath);
  await writeFile(join(archivedPath, "uncommitted.txt"), "Keep this file");
  const base = f.service.snapshot();
  const history = { workspaceId: "workspace", name: "Workspace", projectName: "Project", deviceName: "Mac", path: archivedPath, branch: "", keepsDirectory: true, runningSessionCount: 1, risks: [], checkedAt: iso(origin), outcome: "failed", updatedAt: iso(origin), error: "Old cleanup failed" };
  const codex = { codexSessionId: "saved-chat", workspaceId: "workspace", terminalId: "session", projectId: "project", projectName: "Project", projectCode: "project", deviceId: "dev_local", deviceName: "Mac", workspaceName: "Workspace", cwd: archivedPath, firstSeenAt: iso(origin), lastSeenAt: iso(origin) };
  const oldThread = { ...thread(), todos: [{ id: "kept-todo", title: "Remember", date: "2026-12-11", createdAt: iso(origin), updatedAt: iso(origin) }], codexSessions: [codex], status: "archived", archivedAt: iso(origin + 3 * DAY_MS), elapsedMs: undefined, activeSince: undefined };
  const saved = { ...base, schemaVersion: 19, workThreads: [oldThread, { ...thread(), id: "active", status: "active" }],
    workspaces: [{ ...base.workspaces[0]!, path: archivedPath, deletion: history }, { ...base.workspaces[0]!, id: "standalone", workThreadId: undefined }, { ...base.workspaces[0]!, id: "active-workspace", workThreadId: "active" }],
    sessions: [...base.sessions, { ...base.sessions[0]!, id: "active-session", workspaceId: "active-workspace", status: "exited" }],
    browserTabs: [{ id: "old-browser", workspaceId: "workspace", title: "Browser", url: "", order: 0, createdAt: "now", updatedAt: "now" }, { id: "active-browser", workspaceId: "active-workspace", title: "Kept browser", url: "", order: 0, createdAt: "now", updatedAt: "now" }],
    filePreviewTabs: [{ id: "old-preview", workspaceId: "workspace", path: "/preview", fileType: "markdown", order: 1, createdAt: "now", updatedAt: "now" }] };
  const original = JSON.stringify(saved);
  await writeFile(f.path, original);
  const migratedStore = new JsonStore(f.path);
  const migratedService = new WorkspaceService(migratedStore, f.terminals, () => { throw new Error("Migration must never access Git"); });
  await migratedService.initialize(); t.after(() => migratedService.shutdown());
  const migrated = migratedService.snapshot();
  assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSION);
  const retired = migrated.workThreads[0]!;
  assert.equal(retired.status, "finished"); assert.equal(retired.completion, undefined);
  assert.equal(retired.finishedAt, oldThread.archivedAt); assert.equal(retired.elapsedMs, 3 * DAY_MS);
  assert.deepEqual(retired.projectIds, ["project"]);
  assert.deepEqual(migrated.workspaces.map((item) => item.id), ["standalone", "active-workspace"]);
  assert.deepEqual(migrated.sessions.map((item) => item.id), ["active-session"]);
  assert.deepEqual(migrated.browserTabs.map((item) => item.id), ["active-browser"]);
  assert.equal(migrated.filePreviewTabs.length, 0);
  assert.deepEqual(retired.todos, oldThread.todos);
  assert.deepEqual(retired.codexSessions, [codex]);
  assert.deepEqual(retired.workspaceChanges, [history]);
  assert.equal(retired.document, oldThread.document);
  assert.deepEqual(migrated.projects, base.projects); assert.deepEqual(migrated.checkouts, base.checkouts);
  assert.equal(f.created.length + f.killed.length, 0);
  assert.equal(await readFile(join(archivedPath, "uncommitted.txt"), "utf8"), "Keep this file");
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
  const persisted = await readFile(f.path, "utf8");
  await new JsonStore(f.path).load();
  assert.equal(await readFile(f.path, "utf8"), persisted);
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
});

test("migration estimates missing archive dates, preserves outcomes and does not invent invalid durations", async (t) => {
  const f = await fixture(t);
  const completion = { outcome: "cancelled", note: "Keep outcome", finishedAt: iso(origin + DAY_MS) };
  await writeFile(f.path, JSON.stringify({ ...emptySnapshot(), schemaVersion: 19, workThreads: [
    { ...thread(), status: "archived", completion },
    { ...thread(), id: "unknown", status: "archived", archivedAt: "bad", createdAt: "bad", updatedAt: "bad" }
  ] }));
  const loaded = await new JsonStore(f.path).load();
  assert.deepEqual(loaded.workThreads[0]!.completion, completion);
  assert.equal(loaded.workThreads[0]!.finishedAtEstimated, true);
  assert.equal(loaded.workThreads[0]!.elapsedMs, DAY_MS);
  assert.equal(workThreadElapsedMs(loaded.workThreads[1]!, Date.now()), null);
});

test("migration save failure preserves the original snapshot and backup and retries without publishing partial data", async (t) => {
  const f = await fixture(t);
  const original = JSON.stringify({ ...emptySnapshot(), schemaVersion: 19, workThreads: [{ ...thread(), status: "archived", archivedAt: iso(origin + DAY_MS) }] });
  await writeFile(f.path, original);
  await mkdir(`${f.path}.tmp`);
  const store = new JsonStore(f.path);
  await assert.rejects(() => store.load());
  assert.equal(await readFile(f.path, "utf8"), original);
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
  assert.deepEqual(store.snapshot(), emptySnapshot());
  await rm(`${f.path}.tmp`, { recursive: true });
  assert.equal((await store.load()).workThreads[0]!.status, "finished");
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
});

test("pending cannot interrupt a terminal that has started but has not committed its session record", async (t) => {
  const f = await fixture(t);
  const creation = f.service.createSession({ workspaceId: "workspace", name: "Concurrent shell" });
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }), /initialization/);
  const created = await creation;
  assert.equal(f.killed.includes(created.session.id), false);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  await f.service.pendingWorkThread({ id: "thread" });
});

test("partial cleanup failure from Pending stays frozen and retry only cleans remaining workspaces", async (t) => {
  const f = await fixture(t);
  await f.store.update((draft) => {
    draft.workspaces.push({ ...draft.workspaces[0]!, id: "second", name: "Second" });
    draft.sessions.push({ ...draft.sessions[0]!, id: "second-session", workspaceId: "second" });
  });
  await f.service.pendingWorkThread({ id: "thread", note: "Blocked" });
  const elapsed = f.service.snapshot().workThreads[0]!.elapsedMs;
  const kill = f.terminals.kill;
  f.terminals.kill = (id) => { if (id === "second-session") throw new Error("simulated close failure"); kill(id); };
  await assert.rejects(() => f.service.finishWorkThread({ id: "thread", workspaceIds: ["workspace", "second"], forceWorkspaceIds: [] }), /1 workspace\(s\) deleted/);
  const remaining = f.service.snapshot();
  assert.equal(remaining.workThreads[0]!.status, "pending");
  assert.equal(remaining.workThreads[0]!.elapsedMs, elapsed);
  assert.equal(remaining.workThreads[0]!.completion, undefined);
  assert.deepEqual(remaining.workspaces.map((item) => item.id), ["second"]);
  f.terminals.kill = kill;
  await f.service.finishWorkThread({ id: "thread", workspaceIds: ["second"], forceWorkspaceIds: [] });
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
  assert.equal(f.service.snapshot().workThreads[0]!.elapsedMs, elapsed);
  assert.deepEqual(f.killed, ["session", "second-session"]);
});
