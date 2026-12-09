import "server-only";
import { hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";

/**
 * E-signature provider boundary. No real provider is connected: MockESign is used everywhere until one is chosen and
 * configured (see the production checklist in docs/portal/phase-1-report.md). The mock behaves like a real provider:
 * it issues a reference, and its callbacks are signed with a secret and carry a unique event id, so signature
 * verification, replay protection and idempotent processing are exercised for real.
 */
export interface ESignCallback { providerEventId: string; providerRef: string; event: "signed" | "declined" | "expired"; documentSha256: string }
export interface ESignProvider {
  name: string;
  simulated: boolean;
  createRequest(a: { offerId: string; offerVersion: number; documentSha256: string; signerName: string; signerEmail: string | null }): Promise<{ providerRef: string }>;
  /** Verify the callback against the RAW body. Returns null when the signature is missing or wrong. */
  verifyCallback(rawBody: string, signatureHeader: string | null): ESignCallback | null;
}

const mockSecret = () => hmacSha256Hex(process.env.APP_ENCRYPTION_KEY ?? "dev", "mock-esign-webhook-secret");
export const signMockBody = (rawBody: string) => hmacSha256Hex(mockSecret(), rawBody);

export const MockESign: ESignProvider = {
  name: "mock",
  simulated: true,
  async createRequest() { return { providerRef: `mock_${randomToken(12)}` }; },
  verifyCallback(rawBody, signatureHeader) {
    if (!signatureHeader || !safeEqual(signMockBody(rawBody), signatureHeader)) return null;
    try {
      const j = JSON.parse(rawBody) as Partial<ESignCallback>;
      if (!j.providerEventId || !j.providerRef || !j.documentSha256 || !["signed", "declined", "expired"].includes(j.event ?? "")) return null;
      return { providerEventId: j.providerEventId, providerRef: j.providerRef, event: j.event as ESignCallback["event"], documentSha256: j.documentSha256 };
    } catch { return null; }
  },
};

/** The provider in use. Only the mock exists today. */
export const esignProvider = (): ESignProvider => MockESign;

/** Build a mock callback exactly as the provider would send it (used by the labelled "Simulate signature" step and tests). */
export function buildMockCallback(a: { providerRef: string; event: ESignCallback["event"]; documentSha256: string; providerEventId?: string }) {
  const rawBody = JSON.stringify({ providerEventId: a.providerEventId ?? `mockevt_${randomToken(10)}`, providerRef: a.providerRef, event: a.event, documentSha256: a.documentSha256 });
  return { rawBody, signature: signMockBody(rawBody) };
}
