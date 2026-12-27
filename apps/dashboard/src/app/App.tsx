import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { getFills } from "../api/client.ts";
import { SAMPLE_DATA } from "../api/config.ts";
import { FillsWatch } from "../components/fillsWatch.tsx";
import { ApplicationPage } from "../features/application/ApplicationPage.tsx";
import { BoardPage } from "../features/board/BoardPage.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { PlaceholderPage } from "../features/shell/PlaceholderPage.tsx";
import { ProfilePage } from "../features/profile/ProfilePage.tsx";
import { Shell } from "../features/shell/Shell.tsx";
import { FirstOpen } from "./FirstOpen.tsx";
import { PageViews } from "./PageViews.tsx";
import { SessionGate } from "./SessionGate.tsx";

// A read that gets no answer ends, so that the next one can go.
const loadFills = (signal: AbortSignal): ReturnType<typeof getFills> =>
  getFills({ signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });

export function AppRoutes() {
  return (
    <>
    <Routes>
      <Route element={<Shell />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/home" element={<Navigate to="/" replace />} />
        <Route path="/jobs" element={<BoardPage />} />
        <Route path="/review" element={<PlaceholderPage name="Review" />} />
        <Route path="/today" element={<PlaceholderPage name="Today" />} />
        <Route path="/sources" element={<PlaceholderPage name="Sources" />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/activity" element={<PlaceholderPage name="Activity" />} />
        <Route path="/outreach" element={<PlaceholderPage name="Outreach" />} />
        <Route path="/controls" element={<PlaceholderPage name="Controls" />} />
        <Route path="/jobs/:id" element={<ApplicationPage />} />
      </Route>
    </Routes>
    {/* After the routes, so the page's own request goes first. */}
    <FirstOpen />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "") || "/"}>
      <SessionGate>
        <AppRoutes />
        <PageViews />
        {SAMPLE_DATA ? null : <FillsWatch load={loadFills} />}
      </SessionGate>
    </BrowserRouter>
  );
}
