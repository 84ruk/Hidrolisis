'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import type { Recipe } from '@/lib/reactor';

export type RecipeFormValues = Omit<Recipe, 'id' | 'baseId' | 'version' | 'isLatest' | 'createdAt'>;

interface Props {
  initial?: Partial<RecipeFormValues>;
  onSubmit: (values: RecipeFormValues) => Promise<void>;
  submitLabel?: string;
  /** Si true muestra aviso de que editar creará nueva versión */
  hasLots?: boolean;
}

const DEFAULTS: RecipeFormValues = {
  name: '',
  targetTempC: 55,
  pHMin: 4.5,
  pHMax: 5.5,
  reactionDurationMin: 120,
  inactivationTempC: 80,
  inactivationDurationMin: 15,
};

function NumericField({
  label, name, value, onChange, unit, min, step = 0.1,
}: {
  label: string; name: string; value: number;
  onChange: (v: number) => void; unit?: string; min?: number; step?: number;
}) {
  return (
    <div>
      <Label htmlFor={name}>
        {label}{unit && <span className="ml-1 text-slate-400 font-normal">{unit}</span>}
      </Label>
      <Input
        id={name}
        type="number"
        step={step}
        min={min}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="mt-1"
      />
    </div>
  );
}

export function RecipeForm({ initial, onSubmit, submitLabel = 'Guardar', hasLots }: Props) {
  const [values, setValues] = useState<RecipeFormValues>({ ...DEFAULTS, ...initial });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setField<K extends keyof RecipeFormValues>(key: K, val: RecipeFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: val }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!values.name.trim()) { setError('El nombre es obligatorio'); return; }
    if (values.pHMin >= values.pHMax) { setError('pH mínimo debe ser menor que el máximo'); return; }

    setSaving(true);
    try {
      await onSubmit(values);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error al guardar');
    }
    setSaving(false);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {hasLots && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          Esta receta ya tiene lotes asociados. Al guardar se creará una <strong>nueva versión</strong> — los lotes anteriores conservarán la versión original.
        </div>
      )}

      <div>
        <Label htmlFor="name">Nombre de la receta</Label>
        <Input
          id="name"
          value={values.name}
          onChange={(e) => setField('name', e.target.value)}
          placeholder="Ej. Hidrólisis enzimática estándar"
          className="mt-1"
        />
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-slate-700">Temperatura</legend>
        <div className="grid grid-cols-2 gap-3">
          <NumericField label="T° objetivo" name="targetTempC" unit="°C" value={values.targetTempC} onChange={(v) => setField('targetTempC', v)} />
          <NumericField label="Duración de reacción" name="reactionDurationMin" unit="min" step={1} min={1} value={values.reactionDurationMin} onChange={(v) => setField('reactionDurationMin', v)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumericField label="T° inactivación" name="inactivationTempC" unit="°C" value={values.inactivationTempC} onChange={(v) => setField('inactivationTempC', v)} />
          <NumericField label="Duración inactivación" name="inactivationDurationMin" unit="min" step={1} min={1} value={values.inactivationDurationMin} onChange={(v) => setField('inactivationDurationMin', v)} />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-slate-700">Control de pH</legend>
        <div className="grid grid-cols-2 gap-3">
          <NumericField label="pH mínimo" name="pHMin" value={values.pHMin} onChange={(v) => setField('pHMin', v)} min={0} />
          <NumericField label="pH máximo" name="pHMax" value={values.pHMax} onChange={(v) => setField('pHMax', v)} min={0} />
        </div>
      </fieldset>

      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>
      )}

      <Button type="submit" isLoading={saving} className="w-full">
        {submitLabel}
      </Button>
    </form>
  );
}
