export function PlaceholderPage({ name }: { name: string }) {
  return (
    <div className="pad stack">
      <p className="card cardp">
        {name} is a placeholder. This page is not built yet.
      </p>
    </div>
  );
}
