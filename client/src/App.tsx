import React, { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AgentLayout } from "./agent/AgentLayout";
import { Toaster } from "@/components/ui/sonner";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";

const Home = lazy(() => import("./pages/Home"));
const BlueprintDetail = lazy(() => import("./pages/BlueprintDetail"));
const AtsResumeStudio = lazy(() => import("./pages/AtsResumeStudio"));
const MockInterview = lazy(() => import("./pages/MockInterview"));

const RouteFallback = () => (
  <div className="min-h-dvh bg-[#050507]" aria-busy="true" aria-label="Loading view" />
);

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <Toaster />
        <BrowserRouter>
          <AgentLayout>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/login" element={<Home initialAuthView="login" />} />
                <Route path="/signin" element={<Home initialAuthView="login" />} />
                <Route path="/dashboard" element={<Home />} />
                <Route path="/blueprints" element={<BlueprintDetail />} />
                <Route path="/resume-studio" element={<AtsResumeStudio />} />
                <Route path="/mock-interview" element={<MockInterview />} />
                <Route path="*" element={<Home />} />
              </Routes>
            </Suspense>
          </AgentLayout>
        </BrowserRouter>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
