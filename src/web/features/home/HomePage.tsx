import { useMe } from "../../app/session";

export function HomePage() {
  const me = useMe();
  const first = me.user.name.split(/\s+/)[0] ?? me.user.name;
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <h1 className="text-xl font-semibold tracking-tight">Welcome, {first}</h1>
      <p className="mt-1 text-base text-muted">
        You are signed in as <span className="text-fg">{me.user.email}</span> ({me.user.role}).
      </p>
    </div>
  );
}
