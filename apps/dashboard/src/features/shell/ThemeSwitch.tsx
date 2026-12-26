import { useSyncExternalStore } from "react";
import { Icon } from "../../components/Icon.tsx";
import { currentTheme, subscribeTheme, toggleTheme, type Theme } from "./theme.ts";

const serverTheme = (): Theme => "light";

export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, serverTheme);
  const name = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  return (
    <button type="button" className="ibtn" aria-label={name} title={name} onClick={toggleTheme}>
      <Icon name={theme === "dark" ? "sun" : "moon"} stroke={2} />
    </button>
  );
}
