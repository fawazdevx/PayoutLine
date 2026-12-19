import { useEffect, useState } from "react";

/** Hash routing: #/payments/PMT-1?states=stuck. Works inside the Forge iframe. */
function read(): { parts: string[]; query: URLSearchParams } {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path = "", qs = ""] = raw.split("?");
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(qs) };
}

export function useRoute(): [string[], URLSearchParams] {
  const [r, setR] = useState(read);
  useEffect(() => {
    const on = () => setR(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [r.parts, r.query];
}

export const go = (path: string) => {
  location.hash = `#/${path}`;
};

/** Replaces the query string of the current route without adding history noise. */
export function setQuery(q: Record<string, string | undefined>) {
  const { parts } = read();
  const qs = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
  history.replaceState(null, "", `#/${parts.map(encodeURIComponent).join("/")}${qs ? `?${qs}` : ""}`);
}

/** Moves to a route without a history entry (a default selection, never a click). */
export function replaceRoute(path: string) {
  history.replaceState(null, "", `#/${path}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}
