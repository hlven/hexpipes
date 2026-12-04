import {
  ArrowDownWideNarrow,
  Braces,
  CopyMinus,
  Database,
  Filter,
  Layers,
  Merge,
  PlugZap,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { NodeKind } from '@hexpipes/engine';

export const KIND_ICON: { [K in NodeKind]: LucideIcon } = {
  source: Database,
  param: SlidersHorizontal,
  filter: Filter,
  transform: Braces,
  dedupe: CopyMinus,
  sort: ArrowDownWideNarrow,
  group: Layers,
  union: Merge,
  output: PlugZap,
};

export function KindIcon(props: { kind: NodeKind; size?: number }) {
  const Icon = KIND_ICON[props.kind];
  return <Icon size={props.size ?? 14} strokeWidth={1.75} aria-hidden="true" />;
}
