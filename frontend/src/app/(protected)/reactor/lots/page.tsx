'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { getLots, getRecipes, createLot, type Lot, type LotStatus, type Recipe } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/hooks/useAuth';
import { canOperateReactor } from '@/lib/roles';

const STATUS_LABELS: Record<string, string> = {
  IDLE: 'Inactivo', RUNNING: 'En proceso', COMPLETED: 'Completado', ABORTED: 'Abortado',
};
const STATUS_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'destructive'> = {
  IDLE: 'default', RUNNING: 'warning', COMPLETED: 'success', ABORTED: 'destructive',
};

const PAGE_LIMIT = 20;

export default function LotsPage() {
  const [lots, setLots] = useState<Lot[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<LotStatus | ''>('');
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

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  const loadLots = useCallback(async (p: number, status: LotStatus | '') => {
    setLoading(true);
    const result = await getLots({
      page: p,
      limit: PAGE_LIMIT,
      status: status || undefined,
    });
    if ('error' in result) {
      setFetchError('Error al cargar los lotes');
    } else {
      setLots(result.data.data);
      setTotal(result.data.total);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    async function loadInitial() {
      const [recipesRes] = await Promise.all([getRecipes(), loadLots(1, '')]);
      if ('error' in recipesRes) {
        setFetchError('Error al cargar las recetas');
      } else {
        setRecipes(recipesRes.data);
        if (recipesRes.data.length > 0) setSelectedRecipeId(recipesRes.data[0].id);
      }
    }
    void loadInitial();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleStatusFilter(value: LotStatus | '') {
    setStatusFilter(value);
    setPage(1);
    void loadLots(1, value);
  }

  function handlePageChange(newPage: number) {
    setPage(newPage);
    void loadLots(newPage, statusFilter);
  }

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
      success('Lote creado');
      setShowModal(false);
      setNotes('');
      // Reload first page to show the new lot
      setPage(1);
      void loadLots(1, statusFilter);
    }
    setCreating(false);
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Lotes de proceso</h1>
          <p className="text-sm text-slate-500">
            {total} lote{total !== 1 ? 's' : ''} registrados
          </p>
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
        <Alert variant="warning" className="mb-4">
          No hay recetas disponibles. Crea una receta antes de iniciar un lote.
        </Alert>
      )}

      {/* Filtro de estado */}
      <div className="mb-4 flex items-center gap-2">
        <span className="text-sm text-slate-500">Estado:</span>
        {(['', 'IDLE', 'RUNNING', 'COMPLETED', 'ABORTED'] as const).map((s) => (
          <button
            key={s}
            onClick={() => handleStatusFilter(s as LotStatus | '')}
            className={[
              'rounded-full px-3 py-1 text-xs font-medium transition-colors',
              statusFilter === s
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
            ].join(' ')}
          >
            {s === '' ? 'Todos' : STATUS_LABELS[s]}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <Spinner className="h-8 w-8" />
        </div>
      ) : (
        <>
          <div className="grid gap-3">
            {lots.length === 0 && (
              <Card>
                <CardContent>
                  <p className="py-6 text-center text-sm text-slate-400">
                    {statusFilter ? `Sin lotes con estado "${STATUS_LABELS[statusFilter]}"` : 'Sin lotes todavía'}
                  </p>
                </CardContent>
              </Card>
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

          {/* Paginación */}
          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between">
              <p className="text-sm text-slate-500">
                Página {page} de {totalPages} · {total} lotes
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => handlePageChange(page - 1)}
                >
                  ← Anterior
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => handlePageChange(page + 1)}
                >
                  Siguiente →
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal nuevo lote */}
      {canManage && (
        <Modal open={showModal} onClose={() => setShowModal(false)} title="Nuevo lote">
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
              <Button variant="outline" onClick={() => setShowModal(false)} disabled={creating}>
                Cancelar
              </Button>
              <Button onClick={handleCreate} isLoading={creating} disabled={!selectedRecipeId}>
                Crear lote
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
