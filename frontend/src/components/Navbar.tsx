'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { isAdminOrSuperadmin } from '@/lib/roles';
import { Button } from '@/components/ui/Button';

/* Indicador de línea inferior para el ítem activo */
function NavLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={`relative flex items-center px-4 py-4 text-sm font-medium transition-colors ${
        active
          ? 'text-[var(--accent)]'
          : 'text-[var(--foreground-secondary)] hover:text-[var(--foreground)]'
      }`}
    >
      {children}
      {active && (
        <span
          className="absolute bottom-0 inset-x-0 h-px bg-[var(--accent)]"
          aria-hidden
        />
      )}
    </Link>
  );
}

export function Navbar() {
  const pathname = usePathname();
  const { user, loading, logout } = useAuth();

  return (
    <nav
      className="sticky top-0 z-40 border-b border-[var(--card-border)] bg-[var(--card)]"
      aria-label="Navegación principal"
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 sm:px-6">
        {/* ── Izquierda: logo + navegación ── */}
        <div className="flex items-center">
          {/* Logo marca */}
          <Link
            href="/"
            className="flex items-center gap-3 py-4 pr-6 border-r border-[var(--card-border)] mr-2 select-none"
            aria-label="Hidrolisis — inicio"
          >
            {/* Símbolo HZ con borde acento */}
            <span
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--accent)] text-xs font-bold text-[var(--accent)] bg-[var(--accent)]/10"
              aria-hidden
            >
              HZ
            </span>
            <div className="hidden sm:block">
              <span className="text-sm font-semibold tracking-tight text-[var(--foreground)]">
                Hidrolisis
              </span>
            </div>
          </Link>

          {/* Links de navegación */}
          <div className="flex items-center">
            <NavLink href="/" active={pathname === '/'}>
              Inicio
            </NavLink>

            {!loading && user && (
              <>
                <NavLink href="/dashboard" active={pathname === '/dashboard'}>
                  Dashboard
                </NavLink>
                <NavLink href="/reactor" active={pathname.startsWith('/reactor')}>
                  Reactor
                </NavLink>
                <NavLink href="/profile" active={pathname === '/profile'}>
                  Perfil
                </NavLink>
                {isAdminOrSuperadmin(user.role) && (
                  <>
                    <NavLink href="/devices" active={pathname.startsWith('/devices')}>
                      Dispositivos
                    </NavLink>
                    <NavLink href="/alerts" active={pathname.startsWith('/alerts')}>
                      Alertas
                    </NavLink>
                    <NavLink href="/users" active={pathname === '/users'}>
                      Usuarios
                    </NavLink>
                  </>
                )}
              </>
            )}

            {!loading && !user && (
              <>
                <NavLink href="/login" active={pathname === '/login'}>
                  Iniciar sesión
                </NavLink>
                <NavLink href="/register" active={pathname === '/register'}>
                  Registrarse
                </NavLink>
              </>
            )}
          </div>
        </div>

        {/* ── Derecha: usuario ── */}
        {!loading && user && (
          <div className="flex items-center gap-4">
            <span
              className="hidden max-w-[160px] truncate text-sm text-[var(--foreground-muted)] sm:inline"
              title={user.email}
            >
              {user.email}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => logout()}
            >
              Cerrar sesión
            </Button>
          </div>
        )}
      </div>
    </nav>
  );
}
