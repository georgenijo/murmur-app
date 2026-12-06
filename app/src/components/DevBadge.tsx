/** Marks a development build. Sits to the right of the header's centred title. */
export function DevBadge() {
  if (!import.meta.env.DEV) return null;
  return (
    <div
      data-testid="dev-badge"
      className="absolute left-[calc(50%+5rem)] top-0 z-50 rounded-b-md bg-warning/15 px-2 py-0.5 text-[length:var(--ui-font-micro)] font-semibold uppercase tracking-widest text-warning select-none"
    >
      Dev
    </div>
  );
}
