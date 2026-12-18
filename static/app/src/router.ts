import { useEffect, useState } from "react";

/** Hash routing: #/payments/PMT-1, #/incidents/inc_x. Works inside the Forge iframe. */
export function useRoute(): [string[], (path: string) => void] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [parts, setParts] = useState<string[]>(read);
  useEffect(() => {
    const on = () => setParts(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [parts, (path: string) => (location.hash = `#/${path}`)];
}

export const go = (path: string) => {
  location.hash = `#/${path}`;
};
