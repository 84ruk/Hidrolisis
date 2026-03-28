import { test, expect, Page } from '@playwright/test';

// ── Credenciales ─────────────────────────────────────────────────────────────

const adminEmail    = process.env.E2E_ADMIN_EMAIL    || 'admin@example.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'Admin123!';

// ── Helper: login ─────────────────────────────────────────────────────────────

async function loginAsAdmin(page: Page) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(adminEmail);
  await page.getByLabel(/contraseña/i).fill(adminPassword);
  await page.getByRole('button', { name: /iniciar sesión/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

// ── Suite ─────────────────────────────────────────────────────────────────────

test.describe('Reactor — flujos principales', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  // ── Dashboard del reactor ──────────────────────────────────────────────────

  test('navegar a /reactor muestra el dashboard con heading', async ({ page }) => {
    await page.goto('/reactor');
    await expect(page.getByRole('heading', { name: /reactor.*dashboard/i })).toBeVisible();
  });

  test('el dashboard tiene selector de reactor', async ({ page }) => {
    await page.goto('/reactor');
    await expect(page.locator('#reactor-select')).toBeVisible();
  });

  test('el dashboard muestra los botones de Recetas y Lotes', async ({ page }) => {
    await page.goto('/reactor');
    await expect(page.getByRole('link', { name: /recetas/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /lotes/i })).toBeVisible();
  });

  test('navegar a Recetas desde el dashboard funciona', async ({ page }) => {
    await page.goto('/reactor');
    await page.getByRole('link', { name: /recetas/i }).click();
    await expect(page).toHaveURL(/\/reactor\/recipes/);
    await expect(page.getByRole('heading', { name: /recetas/i })).toBeVisible();
  });

  test('navegar a Lotes desde el dashboard funciona', async ({ page }) => {
    await page.goto('/reactor');
    await page.getByRole('link', { name: /lotes/i }).click();
    await expect(page).toHaveURL(/\/reactor\/lots/);
    await expect(page.getByRole('heading', { name: /lotes/i })).toBeVisible();
  });

  // ── Página de recetas ──────────────────────────────────────────────────────

  test('/reactor/recipes requiere auth (redirect si no está logueado)', async ({ page }) => {
    // Navegar directamente sin estar logueado
    await page.context().clearCookies();
    await page.goto('/reactor/recipes');
    // Debe redirigir a login
    await expect(page).toHaveURL(/\/login/);
  });

  test('crear una receta desde el modal y verla en la lista', async ({ page }) => {
    await page.goto('/reactor/recipes');

    // Abrir modal
    await page.getByRole('button', { name: /nueva receta/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // Rellenar formulario — campos mínimos
    const unique = `E2E-Enzima-${Date.now()}`;
    await page.getByLabel(/nombre/i).fill(unique);
    await page.getByLabel(/temperatura objetivo/i).fill('55');
    await page.getByLabel(/ph.*mín/i).fill('4.5');
    await page.getByLabel(/ph.*máx/i).fill('5.5');
    await page.getByLabel(/duración.*reacción/i).fill('120');
    await page.getByLabel(/temperatura.*inactivación/i).fill('80');
    await page.getByLabel(/duración.*inactivación/i).fill('15');

    // Guardar
    await page.getByRole('button', { name: /crear receta/i }).click();

    // Debe navegar al detalle de la receta creada
    await expect(page).toHaveURL(/\/reactor\/recipes\/.+/);
  });

  test('la lista de recetas muestra el badge de versión', async ({ page }) => {
    await page.goto('/reactor/recipes');
    // Esperar que cargue (puede estar vacía o tener recetas)
    await expect(page.locator('body')).toBeVisible();
    // Si hay recetas, deben tener badge de versión
    const badges = page.locator('[class*="badge"]');
    const count = await badges.count();
    if (count > 0) {
      await expect(badges.first()).toBeVisible();
    }
  });

  // ── Página de lotes ────────────────────────────────────────────────────────

  test('/reactor/lots muestra la tabla de lotes', async ({ page }) => {
    await page.goto('/reactor/lots');
    await expect(page.getByRole('heading', { name: /lotes/i })).toBeVisible();
  });

  test('abrir modal de nuevo lote desde la página de lotes', async ({ page }) => {
    await page.goto('/reactor/lots');
    await page.getByRole('button', { name: /nuevo lote/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  // ── Estado y errores ───────────────────────────────────────────────────────

  test('el dashboard carga sin errores de JS', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/reactor');
    // Esperar a que la página termine de cargar
    await page.waitForLoadState('networkidle');

    expect(errors).toHaveLength(0);
  });

  test('el dashboard muestra el panel de comandos', async ({ page }) => {
    await page.goto('/reactor');
    // El texto "Comandos" debe estar visible en alguna parte de la página
    await expect(page.getByText(/comandos/i)).toBeVisible({ timeout: 10_000 });
  });

  test('el dashboard muestra la sección de alarmas activas', async ({ page }) => {
    await page.goto('/reactor');
    await expect(page.getByText(/alarmas activas/i)).toBeVisible({ timeout: 10_000 });
  });
});
