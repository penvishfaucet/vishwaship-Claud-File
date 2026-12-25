"use client";
import { useEffect } from "react";

/** Tells the owner that the joining link was opened. Runs only in a real browser, so mail scanners do not count. */
export function LinkOpened({ token, opened }: { token: string; opened: (token: string) => Promise<void> }) {
  useEffect(() => { opened(token).catch(() => undefined); }, [token, opened]);
  return null;
}
