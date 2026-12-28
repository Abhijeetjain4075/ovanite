import { Component, type ReactNode, Suspense, lazy, useEffect } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";

import { AdminGate } from "@/components/layout/AdminGate";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import { RouteFallback } from "@/components/layout/RouteFallback";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { PrimaryButton } from "@/components/shared/primitives";
import { BackendActorProvider } from "@/hooks/useBackendActor";

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    void pathname;
    if (hash) return;
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname, hash]);
  return null;
}

const Home = lazy(() => import("@/pages/Home"));
const Products = lazy(() => import("@/pages/Products"));
const About = lazy(() => import("@/pages/About"));
const Contact = lazy(() => import("@/pages/Contact"));
const Waitlist = lazy(() => import("@/pages/Waitlist"));
const Participants = lazy(() => import("@/pages/Participants"));
const SubmitProject = lazy(() => import("@/pages/SubmitProject"));
const SubmissionStatus = lazy(() => import("@/pages/SubmissionStatus"));
const Careers = lazy(() => import("@/pages/Careers"));
const CareerRole = lazy(() => import("@/pages/CareerRole"));
const CareerApply = lazy(() => import("@/pages/CareerApply"));
const CareerStatus = lazy(() => import("@/pages/CareerStatus"));
const ThankYou = lazy(() => import("@/pages/ThankYou"));
const Privacy = lazy(() => import("@/pages/Privacy"));
const Terms = lazy(() => import("@/pages/Terms"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const IdentityCheck = lazy(() => import("@/pages/IdentityCheck"));
const AdminDashboard = lazy(() => import("@/pages/admin/AdminDashboard"));
const AdminFaqs = lazy(() => import("@/pages/admin/AdminFaqs"));
const AdminProducts = lazy(() => import("@/pages/admin/AdminProducts"));
const AdminSiteCopy = lazy(() => import("@/pages/admin/AdminSiteCopy"));
const AdminSubmissions = lazy(() => import("@/pages/admin/AdminSubmissions"));
const AdminTeam = lazy(() => import("@/pages/admin/AdminTeam"));

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error("[app] Unexpected rendering error.", error);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <>
          <PageMeta
            title="Page error"
            description="An unexpected rendering error occurred."
            noIndex
          />
          <main
            role="alert"
            data-ocid="app.error_boundary"
            className="flex min-h-screen items-center bg-background"
          >
            <Container className="py-24 text-center">
              <p className="eyebrow">Error</p>
              <h1 className="mt-4 font-display text-3xl font-bold tracking-tight">
                This page did not load
              </h1>
              <p className="mx-auto mt-4 max-w-md text-sm text-muted-foreground">
                Something interrupted rendering. Reloading the page usually
                fixes it.
              </p>
              <PrimaryButton
                type="button"
                size="lg"
                className="mt-8"
                data-ocid="app.error_boundary.reload_button"
                onClick={() => window.location.reload()}
              >
                Reload
              </PrimaryButton>
            </Container>
          </main>
        </>
      );
    }
    return this.props.children;
  }
}

/**
 * Router and route table only. Page bodies live in `src/pages/*` and are
 * rendered inside `SiteLayout`; admin routes are wrapped in `AdminGate`.
 */
export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <BackendActorProvider>
        <AppErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route element={<SiteLayout />}>
                <Route path="/" element={<Home />} />
                <Route path="/products" element={<Products />} />
                <Route path="/about" element={<About />} />
                <Route path="/contact" element={<Contact />} />
                <Route path="/waitlist" element={<Waitlist />} />
                <Route path="/participants" element={<Participants />} />
                <Route path="/careers" element={<Careers />} />
                <Route path="/careers/status" element={<CareerStatus />} />
                <Route path="/careers/:slug" element={<CareerRole />} />
                <Route path="/careers/:slug/apply" element={<CareerApply />} />
                <Route path="/identity-check" element={<IdentityCheck />} />
                <Route
                  path="/participants/submit"
                  element={<SubmitProject />}
                />
                <Route
                  path="/participants/status"
                  element={<SubmissionStatus />}
                />
                <Route
                  path="/participants/my-submissions"
                  element={<Navigate to="/participants" replace />}
                />
                <Route path="/thank-you" element={<ThankYou />} />
                <Route path="/privacy" element={<Privacy />} />
                <Route path="/terms" element={<Terms />} />
                <Route
                  path="/admin/*"
                  element={
                    <AdminGate>
                      <Routes>
                        <Route index element={<AdminDashboard />} />
                        <Route path="products" element={<AdminProducts />} />
                        <Route path="faqs" element={<AdminFaqs />} />
                        <Route path="site-copy" element={<AdminSiteCopy />} />
                        <Route
                          path="submissions"
                          element={<AdminSubmissions />}
                        />
                        <Route path="team" element={<AdminTeam />} />
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                    </AdminGate>
                  }
                />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </Suspense>
        </AppErrorBoundary>
      </BackendActorProvider>
    </BrowserRouter>
  );
}
