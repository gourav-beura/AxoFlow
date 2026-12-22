export type Field = { label: string; value: string };

export function FieldList({ fields }: { fields: readonly Field[] }) {
  return (
    <dl className="dl">
      {fields.map((field) => (
        <div key={field.label}>
          <dt>{field.label}</dt>
          <dd>{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}
