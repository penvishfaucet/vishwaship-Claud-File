"use client";
import { useEffect } from "react";
import { isAppMode } from "./app-client";

/** React rewrites <html>'s attributes while hydrating: put the installed-app class (set by the head script) back. */
export function AppModeMark() {
  useEffect(() => { if (isAppMode()) document.documentElement.classList.add("app-mode"); }, []);
  return null;
}
