/** Instant loading state for every route below the root — `/`, `/applications`, `/research` are
 * all `force-dynamic` server components with no static shell, so without this file Next.js had
 * nothing to show during a load and the browser just sat on a blank page. A `loading.tsx` file
 * wraps the segment it sits in (and everything below it) in a Suspense boundary automatically —
 * see https://nextjs.org/docs/app/api-reference/file-conventions/loading.
 *
 * One generic skeleton rather than a route-specific one: the three pages it covers are all a
 * header plus a list, and a shape close enough to all three beats maintaining three that each
 * drift from their page. */
function Bar({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-md bg-muted ${className}`} />;
}

export default function Loading() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <div className="flex items-start justify-between gap-4">
        <Bar className="h-8 w-36" />
        <Bar className="h-8 w-24" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Bar className="h-8 w-48" />
        <Bar className="h-8 w-20" />
        <Bar className="h-8 w-20" />
        <Bar className="h-8 w-20" />
      </div>
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }, (_, i) => (
          <Bar key={i} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}
