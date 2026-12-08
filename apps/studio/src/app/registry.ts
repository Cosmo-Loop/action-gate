/**
 * Screen registry — the menu extension seam. Adding a screen = one entry + a component.
 *  group is the rail section. Order = array order. Hash routing (#/pipeline etc.).
 *  icon is a name from components/Icon.tsx. flow marks a screen that lays itself out on a narrow viewport; the others keep
 *  their desktop frame there and scroll inside it (styles/shell.css).
 */
import type { ComponentType } from 'react';
import type { IconName } from '../components/Icon';
import { Pipeline } from '../screens/Pipeline';
import { Graph } from '../screens/Graph';
import { Nodes } from '../screens/Nodes';
import { Query } from '../screens/Query';
import { Agent } from '../screens/Agent';
import { Dev } from '../screens/Dev';

export interface Screen { id: string; title: string; group: string; icon: IconName; component: ComponentType; flow?: boolean }

export const screens: Screen[] = [
  { id: 'pipeline', title: 'Pipeline', group: 'Knowledge', icon: 'pipeline', component: Pipeline, flow: true },
  { id: 'graph',    title: 'Graph',     group: 'Knowledge', icon: 'graph', component: Graph, flow: true },
  { id: 'nodes',    title: 'Nodes',     group: 'Knowledge', icon: 'nodes', component: Nodes, flow: true },
  { id: 'query',    title: 'Query',     group: 'Consume',   icon: 'query', component: Query, flow: true },
  { id: 'agent',    title: 'Agent',     group: 'Consume',   icon: 'agent', component: Agent, flow: true },
  { id: 'dev',      title: 'Dev requests', group: 'Development', icon: 'dev', component: Dev, flow: true },
];

export const defaultScreen = 'pipeline';
