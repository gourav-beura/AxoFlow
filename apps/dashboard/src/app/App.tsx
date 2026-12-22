import { BrowserRouter, Route, Routes } from "react-router";
import { ApplicationPage } from "../features/application/ApplicationPage.tsx";
import { BoardPage } from "../features/board/BoardPage.tsx";
import { PlaceholderPage } from "../features/shell/PlaceholderPage.tsx";
import { Shell } from "../features/shell/Shell.tsx";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route path="/" element={<BoardPage />} />
        <Route path="/home" element={<PlaceholderPage name="Home" />} />
        <Route path="/review" element={<PlaceholderPage name="Review" />} />
        <Route path="/today" element={<PlaceholderPage name="Today" />} />
        <Route path="/sources" element={<PlaceholderPage name="Sources" />} />
        <Route path="/activity" element={<PlaceholderPage name="Activity" />} />
        <Route path="/outreach" element={<PlaceholderPage name="Outreach" />} />
        <Route path="/controls" element={<PlaceholderPage name="Controls" />} />
        <Route path="/jobs/:id" element={<ApplicationPage />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "") || "/"}>
      <AppRoutes />
    </BrowserRouter>
  );
}
