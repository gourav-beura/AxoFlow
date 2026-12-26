// The tinted square with a company's first letter (design/prototype/app.js, av and hash).
export function tint(name: string): number {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % 5;
}

// The first character as a reader sees it, so an emoji is never cut in half.
function initial(name: string): string {
  const [first] = new Intl.Segmenter().segment(name.trim());
  return first?.segment ?? "?";
}

export function CompanyMark({ name }: { readonly name: string }) {
  return (
    <span className={`av a${String(tint(name))}`} aria-hidden="true">
      {initial(name)}
    </span>
  );
}
