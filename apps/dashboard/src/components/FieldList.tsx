export type Field = { label: string; value: string };

export function FieldList({ fields }: { fields: readonly Field[] }) {
  return (
    <dl className="dl">
      {fields.map((field) => (
        <div key={field.label}>
          <span>{field.label}</span>
          <span>{field.value}</span>
        </div>
      ))}
    </dl>
  );
}
