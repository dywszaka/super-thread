import { Terminal } from "lucide-react";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";

export function RunningCodexSessions({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const store = useWorkbenchStore();
  const sessions = [...(snapshot.runningCodexSessions ?? [])].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return <nav className="sidebar-scroll no-drag" aria-label="Running Codex sessions">
    <h2 className="section-heading running-codex-heading">Running Codex <span>{sessions.length}</span></h2>
    {sessions.length === 0 && <p className="sidebar-empty">No running Codex sessions. Enable Codex recording on the device, open a new Terminal and run codex.</p>}
    <ul className="scope-list running-codex-list">
      {sessions.map((session) => {
        const terminal = snapshot.sessions.find((item) => item.id === session.terminalId);
        const workspace = snapshot.workspaces.find((item) => item.id === terminal?.workspaceId);
        if (!terminal || !workspace) return null;
        const thread = snapshot.workThreads.find((item) => item.id === workspace.workThreadId);
        const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
        const project = snapshot.projects.find((item) => item.id === workspace.projectId);
        const title = session.title || `Codex · ${session.codexSessionId.slice(0, 8)}`;
        const context = [terminal.name, workspace.name, device?.name, project?.name, thread?.name].filter(Boolean).join(" · ");
        const selected = store.activeWorkspaceId === workspace.id && store.activeSessionIds[workspace.id] === terminal.id;
        return <li key={`${terminal.id}:${session.runId}`}>
          <button type="button" className={`workspace-tree-row running-codex-row ${selected ? "selected" : ""}`} aria-current={selected ? "page" : undefined}
            title={`${title}\n${context}\n${session.cwd}\n${session.codexSessionId}`} onClick={() => {
              store.openWorkspace(workspace);
              store.setActiveSession(workspace.id, terminal.id);
            }}>
            <Terminal size={14} aria-hidden="true" />
            <span className="workspace-tree-label"><strong>{title}</strong><small>{context}</small></span>
          </button>
        </li>;
      })}
    </ul>
  </nav>;
}
