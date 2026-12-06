/**
 * Active partition (domain) selection — global state behind the shell toggles. Every screen queries the union of this selection.
 *  · Only the disabled ones are persisted (localStorage) → newly appearing partitions are enabled by default.
 *  · param: all enabled = '' (server default = everything, new partitions included) / some = 'a,b' / none = '-' (matches nothing → empty result).
 */
import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type PartitionMeta } from './api';

const KEY = 'studio.domains.off';
let off: Set<string> = new Set();
try { off = new Set<string>(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { /* keep the initial value */ }
let version = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const getSnapshot = () => version;

export function toggleDomain(d: string) {
  if (off.has(d)) off.delete(d); else off.add(d);
  try { localStorage.setItem(KEY, JSON.stringify([...off])); } catch { /* noop */ }
  version++;
  subs.forEach((f) => f());
}

export interface DomainSelection { all: string[]; active: string[]; param: string; isOn: (d: string) => boolean; meta: Record<string, PartitionMeta> }

export function useDomains(): DomainSelection {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  // partition metadata (product/project, label, order) comes from the server; `all` is sorted in that order.
  const q = useQuery({ queryKey: ['partitions'], queryFn: api.partitions, staleTime: 60000 });
  const list = q.data?.partitions ?? [];
  const all = list.map((p) => p.id);
  const meta = Object.fromEntries(list.map((p) => [p.id, p]));
  const active = all.filter((d) => !off.has(d));
  const param = active.length === all.length ? '' : active.join(',') || '-';
  return { all, active, param, isOn: (d) => !off.has(d), meta };
}

/** Domain query-parameter spread — `{...domainQ(param)}` */
export const domainQ = (param: string): Record<string, string> => (param ? { domain: param } : {});
