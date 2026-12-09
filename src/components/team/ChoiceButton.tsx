"use client";
import type { ReactNode } from "react";

/**
 * A submit button for forms that have more than one button (Approve / Send back / Reject).
 * The pressed button's own name and value do not reliably reach a server action, so the choice is also written into a
 * hidden field of the same form just before it is submitted. Without JavaScript the browser sends the button itself.
 */
export function ChoiceButton({ name, value, className, children, ...rest }: { name: string; value: string; className?: string; children: ReactNode; "aria-label"?: string; title?: string }) {
  return (
    <button type="submit" name={name} value={value} className={className} {...rest}
      onClick={(e) => {
        const form = e.currentTarget.form;
        if (!form) return;
        let hidden = form.querySelector<HTMLInputElement>(`input[data-choice="${name}"]`);
        if (!hidden) { hidden = document.createElement("input"); hidden.type = "hidden"; hidden.name = name; hidden.dataset.choice = name; form.appendChild(hidden); }
        hidden.value = value;
      }}>{children}</button>
  );
}
