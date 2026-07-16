'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { isAdminOrSuperadmin } from '@/lib/roles';
import { getStats, type ReactorStats } from '@/lib/reactor';
import { PageContainer } from '@/components/layout/PageContainer';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { Spinner } from '@/components/ui/Spinner';

/* Colores de acento del dark theme */
const ACCENT_CLASSES: Record<string, string> = {
  green:   'text-[var(--status-ok)]',
  yellow:  'text-[var(--status-warn)]',
  red:     'text-[var(--status-critical)]',
  default: 'text-[var(--accent)]',
};

function StatCard({
  title,
  value,
  sub,
  accent = 'default',
}: {
  title: string;
  value: string | number;
  sub?: string;
  accent?: 'green' | 'yellow' | 'red' | 'default';
}) {
  return (
    <Card className="hover:border-[var(--card-border-strong)] transition-colors">
      <CardContent className="py-5">
        <p className="text-sm font-medium text-[var(--foreground-muted)]">
          {title}
        </p>
        <p className={`mt-2 text-3xl font-semibold tabular-nums leading-none ${ACCENT_CLASSES[accent]}`}>
          {value}
        </p>
        {sub && (
          <p className="mt-1.5 text-xs text-[var(--foreground-muted)]">{sub}</p>
        )}
      </CardContent>
    </Card>
  );
}

/* Link de acceso rápido reutilizable */
function QuickLink({
  href,
  variant = 'secondary',
  children,
}: {
  href: string;
  variant?: 'primary' | 'secondary' | 'danger';
  children: React.ReactNode;
}) {
  const cls =
    variant === 'primary'
      ? 'bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]'
      : variant === 'danger'
        ? 'border border-[var(--status-critical)]/40 bg-[var(--status-critical)]/10 text-[var(--status-critical)] hover:bg-[var(--status-critical)]/20'
        : 'border border-[var(--card-border-strong)] bg-[var(--surface-raised)] text-[var(--foreground-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]';

  return (
    <Link
      href={href}
      className={`inline-flex items-center justify-center px-4 py-2 text-sm font-medium transition-colors shadow-sm ${cls}`}
      style={{ borderRadius: 'var(--radius)' }}
    >
      {children}
    </Link>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [stats, setStats] = useState<ReactorStats | null>(null);
  const [statsError, setStatsError] = useState(false);

  useEffect(() => {
    async function load() {
      const result = await getStats();
      if ('error' in result) {
        setStatsError(true);
      } else {
        setStats(result.data);
      }
    }
    void load();
  }, []);

  return (
    <PageContainer>
      <div className="space-y-6">
        {/* Header */}
        <div>
          <p className="text-sm font-medium text-[var(--accent)]">
            Panel de control
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--foreground)]">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-[var(--foreground-secondary)]">
            Bienvenido, {user?.firstName || user?.email}
          </p>
        </div>

        {/* Stats */}
        {statsError ? (
          <p className="font-mono text-xs text-[var(--status-critical)]">
            No se pudo cargar el estado del sistema.
          </p>
        ) : !stats ? (
          <div className="flex h-32 items-center justify-center">
            <Spinner className="h-6 w-6 text-[var(--accent)]" />
          </div>
        ) : (
          <>
            {/* Dispositivos */}
            <div>
              <p className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--foreground-muted)]">
                Dispositivos
              </p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard
                  title="En línea"
                  value={stats.devices.online}
                  sub={`de ${stats.devices.total} registrados`}
                  accent="green"
                />
                <StatCard
                  title="Inactivos"
                  value={stats.devices.stale}
                  sub="Sin respuesta reciente"
                  accent={stats.devices.stale > 0 ? 'yellow' : 'default'}
                />
                <StatCard
                  title="Desconectados"
                  value={stats.devices.offline}
                  accent={stats.devices.offline > 0 ? 'red' : 'default'}
                />
                <StatCard
                  title="Actualizando"
                  value={stats.devices.updating}
                  accent={stats.devices.updating > 0 ? 'yellow' : 'default'}
                />
              </div>
            </div>

            {/* Proceso */}
            <div>
              <p className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--foreground-muted)]">
                Proceso
              </p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard
                  title="Lotes en proceso"
                  value={stats.lots.running}
                  accent={stats.lots.running > 0 ? 'green' : 'default'}
                />
                <StatCard
                  title="Lotes en espera"
                  value={stats.lots.idle}
                  sub={`${stats.lots.total} total`}
                />
                <StatCard
                  title="Alarmas activas"
                  value={stats.activeAlarms}
                  accent={stats.activeAlarms > 0 ? 'red' : 'green'}
                />
                <StatCard
                  title="Alertas operativas"
                  value={stats.activeOperationalAlerts}
                  accent={stats.activeOperationalAlerts > 0 ? 'yellow' : 'green'}
                />
              </div>
            </div>
          </>
        )}

        {/* Accesos rápidos */}
        <Card>
          <CardHeader>
            <CardTitle>Accesos rápidos</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <QuickLink href="/reactor" variant="primary">Reactor</QuickLink>
            <QuickLink href="/reactor/lots">Lotes</QuickLink>
            <QuickLink href="/devices">Dispositivos</QuickLink>
            {stats && stats.activeAlarms > 0 && (
              <QuickLink href="/reactor" variant="danger">
                Alarmas ({stats.activeAlarms})
              </QuickLink>
            )}
            {user && isAdminOrSuperadmin(user.role) && (
              <QuickLink href="/users">Usuarios</QuickLink>
            )}
            <QuickLink href="/profile">Mi perfil</QuickLink>
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
