/** Display masking for identifiers. Customer ids are pseudonymized at ingestion; these mask what remains visible. */
export function maskWallet(addr?: string): string | undefined {
  if (!addr) return addr;
  return addr.length <= 12 ? `${addr.slice(0, 2)}…` : `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function maskEmail(v?: string): string | undefined {
  if (!v) return v;
  const at = v.indexOf("@");
  if (at < 1) return `${v.slice(0, 1)}***`;
  return `${v.slice(0, 1)}***${v.slice(at)}`;
}

export function maskAccount(v?: string): string | undefined {
  if (!v) return v;
  return v.length <= 4 ? "****" : `****${v.slice(-4)}`;
}
