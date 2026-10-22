// Состояние проекта с отменой: перетаскивание открывает «транзакцию», чтобы вся операция отменялась одним шагом.

import { useCallback, useRef, useState } from 'react';

export interface History<T> {
  present: T;
  canUndo: boolean;
  canRedo: boolean;
  /** Записать изменение одним шагом истории. */
  commit: (next: T) => void;
  /** Начать операцию (перетаскивание): текущее состояние уходит в историю один раз. */
  begin: () => void;
  /** Промежуточное состояние операции — без записи в историю. */
  live: (next: T) => void;
  /** Закончить операцию. */
  end: () => void;
  undo: () => void;
  redo: () => void;
  reset: (next: T) => void;
}

const LIMIT = 100;

export function useHistory<T>(initial: () => T): History<T> {
  const [state, setState] = useState(() => ({ past: [] as T[], present: initial(), future: [] as T[] }));
  const inTx = useRef(false);

  const commit = useCallback((next: T) => {
    inTx.current = false;
    setState((s) => ({ past: [...s.past, s.present].slice(-LIMIT), present: next, future: [] }));
  }, []);
  const begin = useCallback(() => {
    if (inTx.current) return;
    inTx.current = true;
    setState((s) => ({ past: [...s.past, s.present].slice(-LIMIT), present: s.present, future: [] }));
  }, []);
  const live = useCallback((next: T) => setState((s) => ({ ...s, present: next })), []);
  const undo = useCallback(() => {
    inTx.current = false;
    setState((s) => (s.past.length ? { past: s.past.slice(0, -1), present: s.past[s.past.length - 1]!, future: [s.present, ...s.future] } : s));
  }, []);
  const redo = useCallback(() => {
    setState((s) => (s.future.length ? { past: [...s.past, s.present], present: s.future[0]!, future: s.future.slice(1) } : s));
  }, []);
  const end = useCallback(() => {
    inTx.current = false;
  }, []);
  const reset = useCallback((next: T) => setState({ past: [], present: next, future: [] }), []);

  return { present: state.present, canUndo: state.past.length > 0, canRedo: state.future.length > 0, commit, begin, live, end, undo, redo, reset };
}
