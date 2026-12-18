import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api";

export interface Loadable<T> {
  data?: T;
  error?: Error;
  loading: boolean;
  reload: () => void;
}

export function useApi<T>(name: string, payload: Record<string, unknown> = {}, deps: unknown[] = []): Loadable<T> {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true });
  const [n, setN] = useState(0);
  const seq = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: caller controls deps
  useEffect(() => {
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    call<T>(name, payload).then(
      (data) => my === seq.current && setState({ data, loading: false }),
      (error: Error) => my === seq.current && setState({ error, loading: false }),
    );
  }, [name, n, ...deps]);
  return { ...state, reload: useCallback(() => setN((x) => x + 1), []) };
}
