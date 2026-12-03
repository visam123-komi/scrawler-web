import { useEffect } from "react";
import { X } from "lucide-react";

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  variant?: "modal" | "drawer";
}

export function Modal({ open, title, onClose, children, variant = "modal" }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const headingId = `dialog-title-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  return (
    <div className={variant === "drawer" ? "dialog-backdrop drawer-backdrop" : "dialog-backdrop"} onClick={onClose}>
      <div
        className={variant === "drawer" ? "drawer-panel" : "modal-panel"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-header">
          <h2 id={headingId}>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={`Close ${title}`}>
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}
