import { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, setOnUpgradeRequired } from "@/api/client";
import { MainLayout } from "@/components/layout/MainLayout";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";
import { SignInAgain } from "@/components/shared/SignInAgain";
import { Toaster } from "@/components/ui/sonner";
import { useAccountLanguage } from "@/hooks/use-account-language";
import { type Action, type Resource, useCan } from "@/hooks/use-can";
import { setInstallPalette } from "@/hooks/use-palette";
import { useTranslation } from "@/i18n";
import { isOwner, managesWorkspace } from "@/lib/roles";
// Loaded before the router mounts, so its back-button listener runs first.
import "@/hooks/use-unsaved-changes";
import Login from "@/pages/Login";
import { getRoutes } from "@/route-registry";
import { useAuthStore } from "@/stores/auth.store";
import { useDisplayFormatsStore } from "@/stores/display-formats.store";
import { useSettingsStore } from "@/stores/settings.store";
import { useUpgradeStore } from "@/stores/upgrade.store";

// Additional routes/slots/tabs can be registered by a downstream overlay or
// plugin at bootstrap. OSS ships and imports none.

const ForgotPassword = lazy(() => import("@/pages/ForgotPassword"));
const ResetPassword = lazy(() => import("@/pages/ResetPassword"));

const Account = lazy(() => import("@/pages/Account"));
const ActivityLog = lazy(() => import("@/pages/ActivityLog"));
const Customers = lazy(() => import("@/pages/Customers"));
const CustomerView = lazy(() => import("@/pages/CustomerView"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Expenses = lazy(() => import("@/pages/Expenses"));
const Einvoices = lazy(() => import("@/pages/Einvoices"));
const Invoices = lazy(() => import("@/pages/Invoices"));
const Products = lazy(() => import("@/pages/Products"));
const QuoteForm = lazy(() => import("@/pages/QuoteForm"));
const QuoteRoute = lazy(() => import("@/pages/QuoteRoute"));
const PublicInvoice = lazy(() => import("@/pages/PublicInvoice"));
const PaymentSuccess = lazy(() => import("@/pages/PaymentSuccess"));
const PublicQuote = lazy(() => import("@/pages/PublicQuote"));
const RecurringInvoiceForm = lazy(() => import("@/pages/RecurringInvoiceForm"));
const RecurringInvoices = lazy(() => import("@/pages/RecurringInvoices"));
const Reports = lazy(() => import("@/pages/Reports"));
const Settings = lazy(() => import("@/pages/Settings"));
const Users = lazy(() => import("@/pages/Users"));
const ClientPortal = lazy(() => import("@/pages/ClientPortal"));
const OnboardingWizard = lazy(() => import("@/pages/OnboardingWizard"));

function ProtectedRoute({
  children,
  skipOnboardingCheck,
}: {
  children: React.ReactNode;
  skipOnboardingCheck?: boolean;
}) {
  const { t } = useTranslation();
  const { user, isLoading } = useAuthStore();
  const settings = useSettingsStore((s) => s.settings);
  const settingsLoading = useSettingsStore((s) => s.isLoading);
  // Dates and amounts follow the formats from Settings, so pages wait for them.
  const formatsReady = useDisplayFormatsStore((s) => s.ready);
  const location = useLocation();

  if (isLoading || (user && (settingsLoading || !formatsReady))) {
    return (
      <div className="min-h-screen flex items-center justify-center" role="status">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </div>
    );
  }

  if (!user) {
    // Come back here after signing in, so a link from an email still works.
    return (
      <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
    );
  }

  // First-run wizard for admins on a fresh setup. The onboarding route opts
  // out so it doesn't redirect to itself.
  if (
    !skipOnboardingCheck &&
    user.is_admin &&
    settings.onboarding_completed !== "true" &&
    location.pathname !== "/onboarding"
  ) {
    return <Navigate to="/onboarding" replace />;
  }

  return <>{children}</>;
}

function RequireEinvoice({ children }: { children: React.ReactNode }) {
  const einvoiceEnabled = useSettingsStore((s) => s.settings.einvoice_enabled === "true");

  if (!einvoiceEnabled) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

/** Owners only: the activity log and admin pages an overlay registers. */
function OwnerRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuthStore();

  if (!isOwner(user)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

/** Owners and Admins: Settings and Users. */
function WorkspaceAdminRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuthStore();

  if (!managesWorkspace(user)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

/** A create or edit form the user's role could never save goes back one level,
 *  to the record or the list, instead of opening. */
function RequirePermission({
  resource,
  action,
  children,
}: {
  resource: Resource;
  action: Action;
  children: React.ReactNode;
}) {
  const can = useCan();

  if (!can(resource, action)) {
    return <Navigate to=".." relative="path" replace />;
  }

  return <>{children}</>;
}

function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4">
      <h1 className="text-4xl font-bold">404</h1>
      <p className="text-muted-foreground">{t("common.page_not_found")}</p>
      <a href="/" className="text-primary hover:underline">
        {t("common.go_to_dashboard")}
      </a>
    </div>
  );
}

// Wire up the 402 upgrade callback once at module level
setOnUpgradeRequired((message) => {
  useUpgradeStore.getState().show(message);
});

function App() {
  const { t } = useTranslation();
  const checkAuth = useAuthStore((s) => s.checkAuth);
  const user = useAuthStore((s) => s.user);
  const pagesKey = useAuthStore((s) => s.pagesKey);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const applyDisplayFormats = useDisplayFormatsStore((s) => s.apply);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  useAccountLanguage();

  // The install-wide theme is public, so it is read before sign-in and the
  // login, portal and shared document pages follow it too. Until it arrives
  // the page shows the value cached by the last visit (see initPalette).
  useEffect(() => {
    api
      .getPublicConfig()
      .then((res) => {
        setInstallPalette(res.data.default_palette);
        applyDisplayFormats(res.data.display_formats);
      })
      .catch(() => applyDisplayFormats(null));
    // A config that never answers must not hold the app back.
    const fallback = setTimeout(() => useDisplayFormatsStore.getState().giveUp(), 4000);
    return () => clearTimeout(fallback);
  }, [applyDisplayFormats]);

  // Settings drive the onboarding redirect, so refresh whenever the user changes.
  useEffect(() => {
    if (user) fetchSettings();
  }, [user, fetchSettings]);

  return (
    <BrowserRouter>
      <ErrorBoundary>
        <Suspense
          fallback={
            <div className="min-h-screen flex items-center justify-center" role="status">
              <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
              <span className="sr-only">{t("common.loading")}</span>
            </div>
          }
        >
          <Routes key={pagesKey}>
            <Route path="/login" element={<Login />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />

            <Route
              path="/onboarding"
              element={
                <ProtectedRoute skipOnboardingCheck>
                  <OnboardingWizard />
                </ProtectedRoute>
              }
            />

            <Route path="/portal/:token" element={<ClientPortal />} />

            <Route path="/public/quote/:shareToken" element={<PublicLayout />}>
              <Route index element={<PublicQuote />} />
            </Route>

            <Route path="/public/invoice/:shareToken" element={<PublicLayout />}>
              <Route index element={<PublicInvoice />} />
            </Route>

            <Route
              element={
                <ProtectedRoute>
                  <MainLayout />
                </ProtectedRoute>
              }
            >
              <Route path="/" element={<Dashboard />} />
              <Route path="/account" element={<Account />} />
              <Route path="/invoices" element={<Navigate to="/invoices/all" replace />} />
              <Route
                path="/invoices/new"
                element={
                  <RequirePermission resource="invoices" action="create">
                    <Invoices />
                  </RequirePermission>
                }
              />
              <Route
                path="/invoices/:id/edit"
                element={
                  <RequirePermission resource="invoices" action="update">
                    <Invoices />
                  </RequirePermission>
                }
              />
              <Route path="/invoices/:id" element={<Invoices />} />
              <Route path="/quotes" element={<Navigate to="/quotes/all" replace />} />
              <Route
                path="/quotes/new"
                element={
                  <RequirePermission resource="invoices" action="create">
                    <QuoteForm />
                  </RequirePermission>
                }
              />
              <Route
                path="/quotes/:id/edit"
                element={
                  <RequirePermission resource="invoices" action="update">
                    <QuoteForm />
                  </RequirePermission>
                }
              />
              <Route path="/quotes/:id" element={<QuoteRoute />} />
              <Route path="/recurring" element={<Navigate to="/recurring/all" replace />} />
              <Route
                path="/recurring/new"
                element={
                  <RequirePermission resource="invoices" action="create">
                    <RecurringInvoiceForm />
                  </RequirePermission>
                }
              />
              <Route
                path="/recurring/:id/edit"
                element={
                  <RequirePermission resource="invoices" action="update">
                    <RecurringInvoiceForm />
                  </RequirePermission>
                }
              />
              <Route path="/recurring/:tab" element={<RecurringInvoices />} />
              <Route path="/reports" element={<Navigate to="/reports/tax-summary" replace />} />
              <Route path="/reports/:tab" element={<Reports />} />
              <Route path="/customers" element={<Customers />} />
              <Route
                path="/customers/new"
                element={
                  <RequirePermission resource="customers" action="create">
                    <Customers />
                  </RequirePermission>
                }
              />
              <Route
                path="/customers/:id/edit"
                element={
                  <RequirePermission resource="customers" action="update">
                    <Customers />
                  </RequirePermission>
                }
              />
              <Route path="/customers/:id" element={<CustomerView />} />
              <Route path="/products" element={<Navigate to="/products/all" replace />} />
              <Route
                path="/products/new"
                element={
                  <RequirePermission resource="products" action="create">
                    <Products />
                  </RequirePermission>
                }
              />
              <Route path="/products/:id" element={<Products />} />
              <Route path="/expenses" element={<Expenses />} />
              <Route
                path="/expenses/new"
                element={
                  <RequirePermission resource="expenses" action="create">
                    <Expenses />
                  </RequirePermission>
                }
              />
              <Route path="/expenses/recurring" element={<Expenses />} />
              <Route path="/expenses/recurring/:id" element={<Expenses />} />
              <Route path="/expenses/:id" element={<Expenses />} />
              <Route
                path="/einvoices"
                element={
                  <RequireEinvoice>
                    <Einvoices />
                  </RequireEinvoice>
                }
              />
              {/* Convenience entry point — templates live under Settings. */}
              <Route path="/templates" element={<Navigate to="/settings/templates" replace />} />
              <Route
                path="/settings"
                element={
                  <WorkspaceAdminRoute>
                    <Navigate to="/settings/general" replace />
                  </WorkspaceAdminRoute>
                }
              />
              <Route
                path="/settings/:tab"
                element={
                  <WorkspaceAdminRoute>
                    <Settings />
                  </WorkspaceAdminRoute>
                }
              />
              <Route
                path="/settings/templates/new"
                element={
                  <WorkspaceAdminRoute>
                    <Settings />
                  </WorkspaceAdminRoute>
                }
              />
              <Route
                path="/settings/templates/:id/edit"
                element={
                  <WorkspaceAdminRoute>
                    <Settings />
                  </WorkspaceAdminRoute>
                }
              />
              <Route
                path="/settings/plugins/:pluginId"
                element={
                  <WorkspaceAdminRoute>
                    <Settings />
                  </WorkspaceAdminRoute>
                }
              />
              <Route
                path="/activity"
                element={
                  <OwnerRoute>
                    <ActivityLog />
                  </OwnerRoute>
                }
              />
              <Route
                path="/users"
                element={
                  <WorkspaceAdminRoute>
                    <Users />
                  </WorkspaceAdminRoute>
                }
              />
              {/* Overlay/plugin protected routes — rendered inside MainLayout
              so they share the authenticated chrome. Admin-scoped ones are
              wrapped in OwnerRoute. */}
              {getRoutes("protected").map((r) => (
                <Route key={`prot:${r.path}`} path={r.path} element={r.element} />
              ))}
              {getRoutes("admin").map((r) => (
                <Route
                  key={`adm:${r.path}`}
                  path={r.path}
                  element={<OwnerRoute>{r.element}</OwnerRoute>}
                />
              ))}
              <Route path="*" element={<NotFound />} />
            </Route>

            {/* Overlay-registered routes. A downstream overlay or plugin
            adds routes here without forking App.tsx. */}
            {getRoutes("public").map((r) => (
              <Route key={`pub:${r.path}`} path={r.path} element={r.element} />
            ))}
            {/* After them, so that an overlay's own page wins. */}
            <Route path="/payment/success" element={<PaymentSuccess />} />
            {getRoutes("portal").map((r) => (
              <Route key={`portal:${r.path}`} path={r.path} element={r.element} />
            ))}
          </Routes>
        </Suspense>
        <SignInAgain />
        <Toaster />
      </ErrorBoundary>
    </BrowserRouter>
  );
}

export default App;
