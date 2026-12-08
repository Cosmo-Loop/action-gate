/**
 * The model of a request, chosen from the list the providers returned (a closed set), on every screen that asks the agent.
 * Models are grouped by provider (a model ref is `<provider>::<model>`); a provider the server could not reach says so.
 * A display name stands alone when it names one model of its provider; two models that share a name carry their ids.
 */
import type { AgentModels } from '../lib/api';

export interface ModelGroup { id: string; label: string; ok: boolean; items: { id: string; label: string }[] }

/** The groups of the select, from what GET /api/agent/models returned. */
export function modelGroups(models: AgentModels | undefined): ModelGroup[] {
  if (!models) return [];
  return models.providers.map((p) => {
    const own = models.items.filter((m) => m.provider === p.id);
    return {
      id: p.id, label: `${p.label}${p.ok ? '' : ' (unreachable)'}`, ok: p.ok,
      items: own.map((m) => ({ id: m.id, label: own.filter((x) => x.displayName === m.displayName).length === 1 ? m.displayName : `${m.displayName} · ${m.id.split('::')[1] ?? m.id}` })),
    };
  }).filter((g) => g.items.length);
}

export function ModelSelect({ models, value, onChange, disabled, className = '' }: {
  models: AgentModels | undefined; value: string; onChange: (id: string) => void; disabled?: boolean; className?: string;
}) {
  const groups = modelGroups(models);
  return (
    <select className={`inp ${className}`.trim()} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Model" disabled={disabled}
      title={`Provider › model, chosen per request${value ? ` — ${value}` : ''}`}>
      {groups.length ? groups.map((g) => (
        <optgroup key={g.id} label={g.label}>
          {g.items.map((m) => <option key={m.id} value={m.id} title={m.id}>{m.label}</option>)}
        </optgroup>
      )) : <option value={value}>{value || 'no models listed'}</option>}
    </select>
  );
}
