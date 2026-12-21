import { Fragment, type ReactNode } from 'react';

// Keep stable track boundaries while moving a row, including its transitions.
export function TrackStack({ ids, lanes, children }: {
  ids: string[];
  lanes: string[][];
  children: ReactNode[][];
}) {
  const nodes = new Map(ids.map(id => [id, [] as ReactNode[]]));
  children.forEach((group, i) => group.forEach((node, j) => {
    nodes.get(lanes[i]![j]!)?.push(node);
  }));
  return [...ids].reverse().map(id => <Fragment key={id}>{nodes.get(id)}</Fragment>);
}
