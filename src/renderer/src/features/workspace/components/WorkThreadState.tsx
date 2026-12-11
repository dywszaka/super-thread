import { Pause, Play, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { WorkThreadAge, WorkThreadPendingTime } from "./WorkThreadAge";

export function WorkThreadContinueButton({ thread, onSuccess }: { thread: WorkThread; onSuccess?(): void }): React.ReactNode {
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const client = useQueryClient();
  if (thread.status === "active") return null;
  const pending = thread.status === "pending";
  const Icon = pending ? Play : RotateCcw;
  return <button type="button" className="button" disabled={busy} onClick={async () => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true);
    try {
      if (pending) await window.desktop.continueWorkThread(thread.id);
      else await window.desktop.reopenWorkThread(thread.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      onSuccess?.();
      toast.success(pending ? "Continued. Elapsed time is running." : "Reopened. Create a workspace to continue working.");
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { submitting.current = false; setBusy(false); }
  }}><Icon size={14} aria-hidden="true" />{pending ? "Continue" : "Reopen"}</button>;
}

export function WorkThreadStateBanner({ thread }: { thread: WorkThread }): React.ReactNode {
  if (thread.status !== "pending") return null;
  return <div className="thread-state-banner no-drag">
    <div><strong><Pause size={14} aria-hidden="true" /> Pending · elapsed time paused</strong>
      {thread.lastPending?.note && <p className="selectable">{thread.lastPending.note}</p>}
      <small><WorkThreadAge thread={thread} /> · <WorkThreadPendingTime thread={thread} /></small>
    </div>
    <div className="thread-state-actions"><WorkThreadContinueButton thread={thread} /><button type="button" className="button" onClick={() => useWorkbenchStore.getState().openPendingWorkThread(thread.id, true)}>Edit note</button></div>
  </div>;
}
