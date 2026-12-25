import type { ToastAction } from '../types/closet.ts';

interface ToastProps {
  toast: ToastAction | null;
  onDismiss: () => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
  if (!toast) return null;

  return (
    <div className="toast-region" role="status" aria-live="polite">
      <div key={toast.id} className="toast-bar">
        <span>{toast.message}</span>
        {toast.onUndo && (
          <button
            type="button"
            className="toast-undo"
            onClick={() => {
              toast.onUndo?.();
              onDismiss();
            }}
          >
            {toast.undoLabel ?? 'Undo'}
          </button>
        )}
      </div>
    </div>
  );
}
