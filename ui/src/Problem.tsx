export function Problem({ title, errors }: { title: string; errors: string[] }) {
  return (
    <section className="problem" role="alert">
      <h3>{title}</h3>
      <ul>
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </section>
  );
}
