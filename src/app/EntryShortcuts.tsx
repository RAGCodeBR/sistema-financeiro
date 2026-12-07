import { useEffect } from "react";

export default function EntryShortcuts({ open, allowIncome }: {
  open: (kind: "despesa" | "receita") => void;
  allowIncome: boolean;
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== "d" && key !== "r") return;
      if (key === "r" && !allowIncome) return;
      if (event.composedPath().some(node => node instanceof Element && (
        node.matches("input, textarea, select, [role=textbox], [role=combobox], [role=searchbox]") ||
        (node instanceof HTMLElement && node.isContentEditable)
      ))) return;
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
      event.preventDefault();
      open(key === "d" ? "despesa" : "receita");
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, allowIncome]);
  return null;
}
