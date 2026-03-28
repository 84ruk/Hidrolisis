'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { getLots, getRecipes, createLot, type Lot, type Recipe } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/hooks/useAuth';
import { canOperateReactor } from '@/lib/roles';

const STATUS_LABELS: Record<string, string> = {
  IDLE: 'Inactivo', RUNNING: 'En proceso', COMPLETED: 'Completado', ABORTED: 'Abortado',
};
const STATUS_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'destructive'> = {
  IDLE: 'default', RUNNING: 'warning', COMPLETED: 'success', ABORTED: 'destructive',
};

export default function LotsPage() {
  const [lots, setLots] = useState<Lot[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [selectedRecipeId, setSelectedRecipeId] = useState('');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const { success, error: toastError } = useToast();
  const { user } = useAuth();
  const canManage = user ? canOperateReactor(user.role) : false;

  useEffect(() => {
    async function load() {
      const [lotsRes, recipesRes] = await Promise.all([getLots(), getRecipes()]);
      if ('error' in lotsRes || 'error' in recipesRes) {
        setFetchError('Error al cargar los datos');
      } else {
        setLots(lotsRes.data);
        setRecipes(recipesRes.data);
        if (recipesRes.data.length > 0) setSelectedRecipeId(recipesRes.data[0].id);
      }
      setLoading(false);
    }
    load();
  }, []);

  async function handleCreate() {
    if (!canManage) {
      toastError('No tienes permisos para crear lotes');
      return;
    }
    if (!selectedRecipeId) return;
    setCreating(true);
    const result = await createLot({ recipeId: selectedRecipeId, notes: notes || undefined });
    if ('error' in result) {
      toastError(result.error.message);
    } else {
      setLots((prev) => [result.data, ...prev]);
      setShowModal(false);
      setNotes('');
      success('Lote creado');
    }
    setCreating(false);
  }

  if (loading) {
    return <div className="flex min-h-[60vh] items-center justify-center"><Spinner className="h-8 w-8" /></div>;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Lotes de proceso</h1>
          <p className="text-sm text-slate-500">{lots.length} lote{lots.length !== 1 ? 's' : ''} registrados</p>
        </div>
        <div className="flex gap-2">
          <Link href="/reactor"><Button variant="outline" size="sm">← Dashboard</Button></Link>
          {canManage ? (
            <Button size="sm" onClick={() => setShowModal(true)} disabled={recipes.length === 0}>
              Nuevo lote
            </Button>
          ) : (
            <span className="text-xs text-slate-500 self-center">
              Solo operadores autorizados pueden crear lotes.
            </span>
          )}
        </div>
      </div>

      {fetchError && <Alert variant="error" className="mb-4">{fetchError}</Alert>}
      {recipes.length === 0 && !loading && (
        <Alert variant="warning" className="mb-4">No hay recetas disponibles. Crea una receta antes de iniciar un lote.</Alert>
      )}

      <div className="grid gap-3">
        {lots.length === 0 && (
          <Card><CardContent><p className="py-6 text-center text-sm text-slate-400">Sin lotes todavía</p></CardContent></Card>
        )}
        {lots.map((lot) => (
          <Link key={lot.id} href={`/reactor/lots/${lot.id}`} className="group">
            <Card className="transition-shadow group-hover:shadow-md">
              <CardContent className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Badge variant={STATUS_VARIANT[lot.status]}>{STATUS_LABELS[lot.status]}</Badge>
                    <span className="text-sm font-medium text-slate-700 truncate">
                      {lot.recipe.name} v{lot.recipe.version}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    Creado {new Date(lot.createdAt).toLocaleString('es-MX')}
                    {lot.startedAt && ` · Iniciado ${new Date(lot.startedAt).toLocaleString('es-MX')}`}
                  </p>
                  {lot.notes && <p className="mt-1 text-xs text-slate-500 truncate">{lot.notes}</p>}
                </div>
                <span className="text-slate-300 group-hover:text-slate-500">→</span>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {/* Modal nuevo lote */}
      {canManage && (
        <Modal
          open={showModal}
          onClose={() => setShowModal(false)}
          title="Nuevo lote"
        >
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Receta</label>
              <select
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                value={selectedRecipeId}
                onChange={(e) => setSelectedRecipeId(e.target.value)}
              >
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} v{r.version} — T:{r.targetTempC}°C · pH {r.pHMin}–{r.pHMax}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Notas (opcional)</label>
              <textarea
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Observaciones del lote..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowModal(false)} disabled={creating}>Cancelar</Button>
              <Button onClick={handleCreate} isLoading={creating} disabled={!selectedRecipeId}>Crear lote</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
