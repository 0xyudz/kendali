export default function AppLoading() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-3">
        <div className="h-3 w-24 animate-pulse rounded-pill bg-canvas-soft" />
        <div className="h-9 w-72 max-w-full animate-pulse rounded-md bg-canvas-soft" />
        <div className="h-4 w-[28rem] max-w-full animate-pulse rounded-md bg-canvas-soft" />
      </div>
      <div className="h-56 animate-pulse rounded-xl bg-canvas" />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-xl bg-canvas" />
        <div className="h-64 animate-pulse rounded-xl bg-canvas" />
      </div>
    </div>
  );
}
