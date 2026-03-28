'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { RecipeForm, type RecipeFormValues } from '@/components/reactor/RecipeForm';
import { getRecipes, createRecipe, type Recipe } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { isAdminOrSuperadmin } from '@/lib/roles';

export default function RecipesPage() {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const { success, error: toastError } = useToast();
  const router = useRouter();
  const { user } = useAuth();
  const canManage = user ? isAdminOrSuperadmin(user.role) : false;

  useEffect(() => {
    async function load() {
      const res = await getRecipes();
      if ('error' in res) {
        setFetchError('Error al cargar las recetas');
      } else {
        setRecipes(res.data);
      }
      setLoading(false);
    }
    load();
  }, []);

  async function handleCreate(values: RecipeFormValues) {
    if (!canManage) {
      toastError('No tienes permisos para crear recetas');
      return;
    }
    const res = await createRecipe(values);
    if ('error' in res) throw new Error(res.error.message);
    success('Receta creada');
    setShowCreate(false);
    router.push(`/reactor/recipes/${res.data.id}`);
  }

  if (loading) {
    return <div className="flex min-h-[60vh] items-center justify-center"><Spinner className="h-8 w-8" /></div>;
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Recetas</h1>
          <p className="text-sm text-slate-500">{recipes.length} receta{recipes.length !== 1 ? 's' : ''} activas</p>
        </div>
        <div className="flex gap-2">
          <Link href="/reactor"><Button variant="outline" size="sm">← Reactor</Button></Link>
          {canManage ? (
            <Button size="sm" onClick={() => setShowCreate(true)}>Nueva receta</Button>
          ) : (
            <span className="text-xs text-slate-500 self-center">
              Solo administradores pueden crear recetas.
            </span>
          )}
        </div>
      </div>

      {fetchError && <Alert variant="error" className="mb-4">{fetchError}</Alert>}

      {/* Lista */}
      <div className="grid gap-3">
        {recipes.length === 0 && (
          <Card>
            <CardContent>
              <p className="py-8 text-center text-sm text-slate-400">
                No hay recetas todavía.{' '}
                <button onClick={() => setShowCreate(true)} className="text-[var(--primary)] hover:underline">
                  Crea la primera.
                </button>
              </p>
            </CardContent>
          </Card>
        )}
        {recipes.map((recipe) => (
          <Link key={recipe.id} href={`/reactor/recipes/${recipe.id}`} className="group">
            <Card className="transition-shadow group-hover:shadow-md">
              <CardContent className="flex items-center gap-4 py-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-800">{recipe.name}</span>
                    <Badge variant="default">v{recipe.version}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    T° objetivo: <strong>{recipe.targetTempC} °C</strong>
                    {' · '}pH: <strong>{recipe.pHMin} – {recipe.pHMax}</strong>
                    {' · '}Reacción: <strong>{recipe.reactionDurationMin} min</strong>
                    {' · '}Inactivación: <strong>{recipe.inactivationTempC} °C / {recipe.inactivationDurationMin} min</strong>
                  </p>
                </div>
                <span className="text-slate-300 group-hover:text-slate-500 flex-shrink-0">→</span>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {/* Modal crear */}
      {canManage && (
        <Modal open={showCreate} onClose={() => setShowCreate(false)} title="Nueva receta">
          <RecipeForm onSubmit={handleCreate} submitLabel="Crear receta" />
        </Modal>
      )}
    </div>
  );
}
