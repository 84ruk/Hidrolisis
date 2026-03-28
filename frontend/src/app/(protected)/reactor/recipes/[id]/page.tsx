'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { RecipeForm, type RecipeFormValues } from '@/components/reactor/RecipeForm';
import {
  getRecipeHistory, updateRecipe, getLots,
  type Recipe, type Lot,
} from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/hooks/useAuth';
import { isAdminOrSuperadmin } from '@/lib/roles';

export default function RecipeDetailPage() {
  const params = useParams();
  const id = params?.id as string;
  const router = useRouter();

  const [history, setHistory] = useState<Recipe[]>([]);
  const [lots, setLots] = useState<Lot[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { success, error: toastError } = useToast();
  const { user } = useAuth();
  const canManage = user ? isAdminOrSuperadmin(user.role) : false;

  // La versión activa es siempre la última del historial
  const recipe = history.find((r) => r.isLatest) ?? history[history.length - 1] ?? null;
  const hasLots = lots.some((l) => l.recipeId === recipe?.id);

  useEffect(() => {
    async function load() {
      const [histRes, lotsRes] = await Promise.all([
        getRecipeHistory(id),
        getLots(),
      ]);
      if ('error' in histRes) {
        setFetchError('Receta no encontrada');
      } else {
        setHistory(histRes.data);
        if (!('error' in lotsRes)) {
          // Filtrar lotes que usan cualquier versión de esta familia
          const familyIds = new Set(histRes.data.map((r) => r.id));
          setLots(lotsRes.data.filter((l) => familyIds.has(l.recipeId)));
        }
      }
      setLoading(false);
    }
    load();
  }, [id]);

  async function handleUpdate(values: RecipeFormValues) {
    if (!canManage) {
      toastError('No tienes permisos para editar recetas');
      return;
    }
    if (!recipe) return;
    const res = await updateRecipe(recipe.id, values);
    if ('error' in res) throw new Error(res.error.message);

    const isNewVersion = res.data.id !== recipe.id;
    success(isNewVersion ? `Nueva versión v${res.data.version} creada` : 'Receta actualizada');
    setEditing(false);

    if (isNewVersion) {
      // Navegar al nuevo id para que el historial se actualice
      router.replace(`/reactor/recipes/${res.data.id}`);
    } else {
      setHistory((prev) => prev.map((r) => (r.id === res.data.id ? res.data : r)));
    }
  }

  if (loading) {
    return <div className="flex min-h-[60vh] items-center justify-center"><Spinner className="h-8 w-8" /></div>;
  }

  if (fetchError || !recipe) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-6">
        <Alert variant="error">{fetchError ?? 'Receta no encontrada'}</Alert>
        <Link href="/reactor/recipes" className="mt-4 inline-block text-sm text-[var(--primary)] hover:underline">← Volver a recetas</Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/reactor/recipes" className="text-sm text-slate-500 hover:text-slate-700">← Recetas</Link>
          <h1 className="mt-1 text-xl font-bold text-slate-900">{recipe.name}</h1>
          <div className="mt-1 flex items-center gap-2">
            <Badge variant="default">v{recipe.version}</Badge>
            {history.length > 1 && (
              <span className="text-xs text-slate-400">{history.length} versiones</span>
            )}
            {lots.length > 0 && (
              <span className="text-xs text-slate-400">· {lots.length} lote{lots.length !== 1 ? 's' : ''}</span>
            )}
          </div>
        </div>
        {!editing && canManage && (
          <Button size="sm" onClick={() => setEditing(true)}>Editar receta</Button>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Principal */}
        <div className="space-y-6 lg:col-span-3">
          {editing && canManage ? (
            <Card>
              <CardHeader>
                <CardTitle>Editar receta</CardTitle>
              </CardHeader>
              <CardContent>
                <RecipeForm
                  initial={{
                    name: recipe.name,
                    targetTempC: recipe.targetTempC,
                    pHMin: recipe.pHMin,
                    pHMax: recipe.pHMax,
                    reactionDurationMin: recipe.reactionDurationMin,
                    inactivationTempC: recipe.inactivationTempC,
                    inactivationDurationMin: recipe.inactivationDurationMin,
                  }}
                  onSubmit={handleUpdate}
                  submitLabel="Guardar cambios"
                  hasLots={hasLots}
                />
                <Button variant="ghost" size="sm" className="mt-3 w-full" onClick={() => setEditing(false)}>
                  Cancelar
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader><CardTitle>Parámetros de proceso</CardTitle></CardHeader>
              <CardContent>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">T° objetivo</dt>
                    <dd className="mt-1 text-2xl font-bold text-slate-800">{recipe.targetTempC} <span className="text-base font-normal text-slate-500">°C</span></dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Duración reacción</dt>
                    <dd className="mt-1 text-2xl font-bold text-slate-800">{recipe.reactionDurationMin} <span className="text-base font-normal text-slate-500">min</span></dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Rango pH</dt>
                    <dd className="mt-1 text-lg font-semibold text-slate-800">{recipe.pHMin} – {recipe.pHMax}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">T° inactivación</dt>
                    <dd className="mt-1 text-lg font-semibold text-slate-800">{recipe.inactivationTempC} °C / {recipe.inactivationDurationMin} min</dd>
                  </div>
                </dl>
              </CardContent>
            </Card>
          )}

          {/* Lotes que usan esta familia */}
          {lots.length > 0 && (
            <Card>
              <CardHeader><CardTitle>Lotes asociados</CardTitle></CardHeader>
              <CardContent>
                <ul className="divide-y divide-slate-100">
                  {lots.map((lot) => (
                    <li key={lot.id} className="flex items-center justify-between py-2">
                      <div>
                        <span className="text-sm font-medium text-slate-700">
                          {new Date(lot.createdAt).toLocaleDateString('es-MX')}
                        </span>
                        <span className="ml-2 text-xs text-slate-400">v{lot.recipe.version}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={
                          lot.status === 'COMPLETED' ? 'success' :
                          lot.status === 'ABORTED' ? 'destructive' :
                          lot.status === 'RUNNING' ? 'warning' : 'default'
                        }>
                          {lot.status}
                        </Badge>
                        <Link href={`/reactor/lots/${lot.id}`} className="text-xs text-[var(--primary)] hover:underline">
                          Ver →
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Sidebar — historial de versiones */}
        <div className="lg:col-span-2">
          <Card>
            <CardHeader><CardTitle>Historial de versiones</CardTitle></CardHeader>
            <CardContent>
              <ol className="relative border-l border-slate-200 pl-4 space-y-4">
                {[...history].reverse().map((v) => (
                  <li key={v.id} className="relative">
                    <span className={`absolute -left-[1.1rem] mt-1 flex h-3 w-3 items-center justify-center rounded-full border-2 ${v.isLatest ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-slate-300 bg-white'}`} />
                    <div className="ml-1">
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-semibold ${v.isLatest ? 'text-slate-900' : 'text-slate-500'}`}>
                          v{v.version}
                        </span>
                        {v.isLatest && <Badge variant="success">Activa</Badge>}
                      </div>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {new Date(v.createdAt).toLocaleString('es-MX')}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        T°: {v.targetTempC}°C · pH: {v.pHMin}–{v.pHMax}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
