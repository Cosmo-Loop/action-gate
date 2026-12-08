// @action-gate ui — headless layer (React) of the ActionGate conversation UI. The host renders the components (appearance) — policy: packages/ui/README.md
export * from './types';
export { mergeTrace, execObservation, summarizeObservation, TRUNCATION_MARKER, parseObservationData, seedActionInput, mergeResumeDefault, turnOutcome, type TurnOutcome } from './turns';
export { useAgentTurns, type UseAgentTurnsOptions } from './useAgentTurns';
