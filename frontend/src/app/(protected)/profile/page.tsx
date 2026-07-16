'use client';

import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { PageContainer } from '@/components/layout/PageContainer';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { Badge, Button } from '@/components/ui';
import { useToast } from '@/context/ToastContext';

export default function ProfilePage() {
  const { user } = useAuth();
  const { success, error: toastError } = useToast();

  const [showForm, setShowForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword]     = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  if (!user) return null;

  const statusVariant =
    user.status === 'ACTIVE'
      ? 'success'
      : user.status === 'SUSPENDED'
        ? 'destructive'
        : 'warning';

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (newPassword !== confirmPassword) {
      setFormError('Las contraseñas nuevas no coinciden');
      return;
    }

    setSaving(true);
    const result = await api<{ message: string }>('/auth/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setSaving(false);

    if ('error' in result) {
      setFormError(result.error.message);
      return;
    }

    success('Contraseña actualizada. Las otras sesiones han sido cerradas.', {
      title: 'Contraseña cambiada',
    });
    setShowForm(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  }

  function handleCancel() {
    setShowForm(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setFormError(null);
  }

  return (
    <PageContainer>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Mi perfil
          </h1>
          <p className="mt-1 text-slate-600">Datos de tu cuenta</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Información</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-sm font-medium text-slate-500">Email</dt>
                <dd className="mt-0.5 text-sm text-slate-900">{user.email}</dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-slate-500">Nombre</dt>
                <dd className="mt-0.5 text-sm text-slate-900">{user.firstName || '—'}</dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-slate-500">Apellido</dt>
                <dd className="mt-0.5 text-sm text-slate-900">{user.lastName || '—'}</dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-slate-500">Rol</dt>
                <dd className="mt-1">
                  <Badge variant="default">{user.role}</Badge>
                </dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-slate-500">Estado</dt>
                <dd className="mt-1">
                  <Badge variant={statusVariant}>{user.status}</Badge>
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Contraseña</CardTitle>
            {!showForm && (
              <Button variant="outline" size="sm" onClick={() => setShowForm(true)}>
                Cambiar contraseña
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {!showForm ? (
              <p className="text-sm text-slate-500">
                Al cambiar tu contraseña, todas las sesiones abiertas en otros dispositivos serán cerradas.
              </p>
            ) : (
              <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4 max-w-sm">
                {formError && (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    {formError}
                  </div>
                )}
                <label className="block space-y-1">
                  <span className="text-sm font-medium text-slate-700">Contraseña actual</span>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-sm font-medium text-slate-700">Nueva contraseña</span>
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  />
                  <p className="text-xs text-slate-400">Mínimo 8 caracteres, 1 mayúscula, 1 número, 1 símbolo</p>
                </label>
                <label className="block space-y-1">
                  <span className="text-sm font-medium text-slate-700">Confirmar nueva contraseña</span>
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  />
                </label>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" isLoading={saving}>
                    Guardar contraseña
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={saving} onClick={handleCancel}>
                    Cancelar
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
