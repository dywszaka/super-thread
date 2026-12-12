import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AppSnapshot } from "@/shared/domain";
import { MAX_WORK_THREAD_PENDING_NOTE_LENGTH } from "@/shared/contract";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";

export function PendingWorkThreadDialog({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const { pendingThreadId, pendingNoteOnly, closeDialog } = useWorkbenchStore();
  const thread = snapshot.workThreads.find((item) => item.id === pendingThreadId);
  return thread ? <PendingForm key={`${thread.id}-${pendingNoteOnly}`} id={thread.id} noteOnly={pendingNoteOnly} initialNote={pendingNoteOnly ? thread.lastPending?.note ?? "" : ""} close={closeDialog} /> : null;
}

function PendingForm({ id, noteOnly, initialNote, close }: { id: string; noteOnly: boolean; initialNote: string; close(): void }): React.ReactNode {
  const [note, setNote] = useState(initialNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const trigger = useRef(document.activeElement);
  const fieldId = useId();
  const client = useQueryClient();
  return <Modal open title={noteOnly ? "Edit pending note" : "Pending work thread"}
    description={noteOnly ? "Record what you are waiting for before continuing." : "Pause elapsed time and move to Pending. Workspaces and terminals are kept; running programs continue."}
    busy={busy} submitLabel={noteOnly ? "Save note" : "Pending"} onClose={close} onCloseAutoFocus={(event) => {
      if (trigger.current?.isConnected) return;
      // Pending can remove its invoking row from the Active list or Pinned section.
      event.preventDefault();
      const target = [...document.querySelectorAll<HTMLButtonElement>('.thread-state-actions button, button[aria-controls="sidebar-pending"], .thread-status-filter button')].find((button) => button.offsetParent !== null);
      target?.focus();
    }} onSubmit={async (event) => {
      event.preventDefault();
      if (submitting.current) return;
      submitting.current = true;
      setBusy(true); setError("");
      try {
        if (noteOnly) await window.desktop.updateWorkThreadPendingNote({ id, note });
        else await window.desktop.pendingWorkThread({ id, note });
        await client.invalidateQueries({ queryKey: ["snapshot"] });
        close();
        toast.success(noteOnly ? "Pending note saved" : "Moved to Pending. Elapsed time is paused.", noteOnly ? undefined : {
          action: { label: "Continue", onClick: () => { void window.desktop.continueWorkThread(id).catch((cause) => toast.error(String(cause))); } }
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': /, "") : String(cause));
      } finally { submitting.current = false; setBusy(false); }
    }}>
    <div className="field">
      <label htmlFor={fieldId}>What are you waiting for? (optional)</label>
      <small id={`${fieldId}-hint`}>For example: waiting for the API release, then continue integration.</small>
      <textarea id={fieldId} name="pendingNote" className="pending-note" aria-describedby={`${fieldId}-hint${error ? ` ${fieldId}-error` : ""}`} maxLength={MAX_WORK_THREAD_PENDING_NOTE_LENGTH} rows={4} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} autoFocus />
    </div>
    {error && <p id={`${fieldId}-error`} className="creation-error" role="alert">{error}</p>}
  </Modal>;
}
