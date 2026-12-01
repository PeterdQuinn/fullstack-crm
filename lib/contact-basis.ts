/** A generic B2B label is not evidence of where a contact address came from. */
export function hasVerifiedContactBasis(value: unknown): boolean {
  const basis = String(value || "").trim();
  return basis.length >= 8 && !/^(public business listing,?\s*b2b outreach|b2b outreach|unknown|unverified)$/i.test(basis);
}
