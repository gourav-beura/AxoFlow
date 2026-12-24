import { Axolotl } from "../../components/Axolotl.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";

export function PlaceholderPage({ name }: { name: string }) {
  return (
    <div className="pad placeholder">
      <SpotlightCard className="card cardp">
        <Axolotl size={72} />
        <p>{name} is a placeholder. This page is not built yet.</p>
      </SpotlightCard>
    </div>
  );
}
