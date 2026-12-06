/**
 * Screen registry — the menu extension seam. Adding a screen = one entry + a component.
 *  group is the sidebar section. Order = array order. Hash routing (#/pipeline etc.).
 */
import type { ComponentType } from 'react';
import { Pipeline } from '../screens/Pipeline';
import { Graph } from '../screens/Graph';
import { Nodes } from '../screens/Nodes';
import { Query } from '../screens/Query';
import { Agent } from '../screens/Agent';
import { Dev } from '../screens/Dev';

export interface Screen { id: string; title: string; group: string; icon: string; component: ComponentType }

export const screens: Screen[] = [
  { id: 'pipeline', title: 'Pipeline', group: 'Knowledge', icon: '⚙', component: Pipeline },
  { id: 'graph',    title: 'Graph',     group: 'Knowledge', icon: '◉', component: Graph },
  { id: 'nodes',    title: 'Nodes',     group: 'Knowledge', icon: '▤', component: Nodes },
  { id: 'query',    title: 'Query',     group: 'Consume',   icon: '?', component: Query },
  { id: 'agent',    title: 'Agent',     group: 'Consume',   icon: '✦', component: Agent },
  { id: 'dev',      title: 'Dev requests', group: 'Development', icon: '⎇', component: Dev },
];

export const defaultScreen = 'pipeline';
