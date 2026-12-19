"use client";
import { useEffect, useState } from "react";
import { AD_SOURCE_KEY, adSourceFromQuery } from "@/lib/ad-source";

/** Keeps the ad tags of this visit for the tab. Rendered on /signup/ as soon as the page opens. */
export function RememberAdSource() {
  useEffect(() => {
    const a = adSourceFromQuery(window.location.search);
    if (a) try { sessionStorage.setItem(AD_SOURCE_KEY, JSON.stringify(a)); } catch { /* private mode: the sign-up works without it */ }
  }, []);
  return null;
}

/** Hidden field of the sign-up / welcome form, so the CRM lead shows which ad brought the customer. */
export function AdSourceField() {
  const [v, setV] = useState("");
  useEffect(() => { try { setV(sessionStorage.getItem(AD_SOURCE_KEY) ?? ""); } catch { /* ignore */ } }, []);
  return <input type="hidden" name="adSource" value={v} readOnly />;
}
